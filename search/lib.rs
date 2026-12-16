//! Per-space term partitioning and sparse vector ranking. No network or filesystem.
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

type Count = HashMap<usize, usize>;
#[derive(Default)]
struct Doc {
    kind: u8,
    length: usize,
    norm: f64,
}
struct Posting {
    row: usize,
    count: usize,
}
#[derive(Default)]
struct Term {
    rows: Vec<Posting>,
    neighbors: Vec<(usize, f64)>,
    in_shards: Vec<usize>,
    idf: f64,
}
#[derive(Default)]
struct Shard {
    terms: HashSet<usize>,
    docs: HashSet<usize>,
}
#[derive(Default)]
struct Index {
    names: BTreeMap<String, usize>,
    terms: Vec<Term>,
    docs: Vec<Doc>,
    shards: Vec<Shard>,
    average: f64,
    graph_sets: usize,
}
#[derive(Default)]
struct Hit {
    row: usize,
    score: f64,
    similarity: f64,
    exact: usize,
}
struct ResultSet {
    hits: Vec<Hit>,
    probes: usize,
    matched: usize,
}

fn split(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|v| v.chars().nth(1).is_some() && v.len() <= 128)
        .map(|s| s.to_lowercase().replace('ё', "е"))
        .collect()
}
// Convert a whole word typed with the other keyboard layout. Only
// use the alternate spelling when it exists in this space's dictionary.
fn other_layout(word: &str) -> Option<String> {
    const KEYS: &str = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
    const LETTERS: &str = "йцукенгшщзхъфывапролджэячсмитьбю";
    let (from, to) = if word.is_ascii() {
        (KEYS, LETTERS)
    } else {
        (LETTERS, KEYS)
    };
    word.chars()
        .map(|ch| {
            let i = from.chars().position(|k| k == ch)?;
            to.chars().nth(i)
        })
        .collect()
}

// The prefix scan misses a mistake in either of the first two letters.
// Use bounded dictionary probes instead of walking the entire vocabulary.
fn leading_edits(names: &BTreeMap<String, usize>, word: &str, out: &mut Vec<usize>) {
    let chars: Vec<_> = word.chars().collect();
    let alphabet = if chars.iter().skip(1).all(char::is_ascii_alphabetic) {
        "abcdefghijklmnopqrstuvwxyz"
    } else if chars.iter().skip(1).all(|c| ('а'..='я').contains(c)) {
        "абвгдежзийклмнопрстуфхцчшщъыьэюя"
    } else {
        return;
    };
    let mut probe = |candidate: &str| {
        if let Some(&v) = names.get(candidate) {
            out.push(v);
        }
    };
    let mut candidate = String::with_capacity(word.len() + 4);
    for position in 0..2 {
        let prefix: String = chars[..position].iter().collect();
        let suffix: String = chars[position + 1..].iter().collect();
        probe(&(prefix.clone() + &suffix));
        candidate.clear();
        candidate.push_str(&prefix);
        candidate.push(chars[position + 1]);
        candidate.push(chars[position]);
        candidate.extend(&chars[position + 2..]);
        probe(&candidate);
        for ch in alphabet.chars() {
            candidate.clear();
            candidate.push_str(&prefix);
            candidate.push(ch);
            candidate.push_str(&suffix);
            probe(&candidate);
            candidate.insert(prefix.len() + ch.len_utf8(), chars[position]);
            probe(&candidate);
        }
    }
}

// One substitution, omission, insertion or adjacent transposition.
fn nearby_word(a: &str, b: &str) -> bool {
    let (a, b) = (a.chars().collect::<Vec<_>>(), b.chars().collect::<Vec<_>>());
    if a.len().abs_diff(b.len()) > 1 || !b.iter().all(|c| c.is_alphabetic()) {
        return false;
    }
    let common = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let (x, y) = (&a[common..], &b[common..]);
    match x.len().cmp(&y.len()) {
        std::cmp::Ordering::Less => x == &y[1..],
        std::cmp::Ordering::Greater => &x[1..] == y,
        std::cmp::Ordering::Equal => {
            !x.is_empty()
                && (x[1..] == y[1..]
                    || (x.len() > 1 && x[0] == y[1] && x[1] == y[0] && x[2..] == y[2..]))
        }
    }
}
fn npmi(n: usize, a: usize, b: usize, together: usize) -> f64 {
    if together == 0 || together >= n {
        return 0.0;
    }
    let p = together as f64 / n as f64;
    ((p * n as f64 * n as f64 / (a as f64 * b as f64)).ln() / (-p.ln())).clamp(-1.0, 1.0)
}

#[derive(Default)]
struct Graph {
    sets: HashSet<Vec<usize>>,
    singles: Count,
    edges: HashMap<(usize, usize), usize>,
}
impl Graph {
    fn add(&mut self, mut row: Vec<usize>) {
        if self.sets.len() >= 60000 || self.edges.len() >= 380000 {
            return;
        }
        row.sort_unstable();
        row.dedup();
        row.truncate(12);
        if row.is_empty() || !self.sets.insert(row.clone()) {
            return;
        }
        for (i, &a) in row.iter().enumerate() {
            *self.singles.entry(a).or_default() += 1;
            for &b in &row[i + 1..] {
                *self.edges.entry((a, b)).or_default() += 1
            }
        }
    }
}
fn root(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i]
    }
    i
}
impl Index {
    fn build(records: &str, query_count: usize) -> Index {
        let mut idx = Index::default();
        let mut graph = Graph::default();
        let mut source = records.split_terminator('\n');
        let training: Vec<_> = source.by_ref().take(query_count).collect();
        let mut total = 0;
        for record in source {
            let (kind, body) = record.split_once('\t').unwrap_or(("0", record));
            let mut tf: Count = HashMap::new();
            let mut context = Vec::new();
            let mut length = 0;
            let row = idx.docs.len();
            for name in split(body) {
                let alpha = name.chars().all(char::is_alphabetic);
                let id = *idx.names.entry(name).or_insert_with(|| {
                    idx.terms.push(Term::default());
                    idx.terms.len() - 1
                });
                if alpha && training.is_empty() {
                    context.push(id);
                    if context.len() == 9 {
                        graph.add(context.clone());
                        context.drain(0..6);
                    }
                }
                length += 1;
                *tf.entry(id).or_default() += 1;
            }
            if training.is_empty() {
                graph.add(context)
            }
            total += length;
            for (id, count) in tf {
                idx.terms[id].rows.push(Posting { row, count });
            }
            idx.docs.push(Doc {
                kind: kind.parse().unwrap_or(0),
                length,
                norm: 0.0,
            });
        }
        for text in training {
            graph.add(
                split(text)
                    .into_iter()
                    .filter(|w| w.chars().all(char::is_alphabetic))
                    .filter_map(|w| idx.names.get(&w).copied())
                    .collect(),
            );
        }
        let n = idx.docs.len().max(1);
        idx.graph_sets = graph.sets.len();
        idx.average = (total as f64 / n as f64).max(1.0);
        for term in &mut idx.terms {
            term.idf = (n as f64 / (term.rows.len() + 1) as f64).ln() + 1.0
        }
        // One posting per term and document also supplies the document norm.
        // Visit terms in ID order so floating point sums are deterministic.
        for term in &idx.terms {
            for posting in &term.rows {
                idx.docs[posting.row].norm +=
                    ((1.0 + (posting.count as f64).ln()) * term.idf).powi(2);
            }
        }
        for doc in &mut idx.docs {
            doc.norm = doc.norm.sqrt().max(1e-10);
        }
        let mut edges = Vec::new();
        for ((a, b), c) in graph.edges {
            let score = npmi(idx.graph_sets, graph.singles[&a], graph.singles[&b], c);
            if score > 0.08 && (c >= 2 || idx.graph_sets < 60) {
                let weight = score * (c as f64 / (c + 1) as f64);
                idx.terms[a].neighbors.push((b, weight));
                idx.terms[b].neighbors.push((a, weight));
                edges.push((a, b, weight));
            }
        }
        for t in &mut idx.terms {
            t.neighbors
                .sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
            t.neighbors.truncate(14);
        }
        edges.sort_by(|a, b| b.2.total_cmp(&a.2).then(a.0.cmp(&b.0)).then(a.1.cmp(&b.1)));
        idx.partition(edges);
        idx
    }

    fn place(&mut self, t: usize, shard: usize) {
        let term = &mut self.terms[t];
        let s = &mut self.shards[shard];
        term.in_shards.push(shard);
        s.docs.extend(term.rows.iter().map(|p| p.row));
        s.terms.insert(t);
    }

    // Deterministic, volume-bounded clustering. Edge order supplies affinity;
    // the final packing pass also places isolated and numeric terms.
    fn partition(&mut self, edges: Vec<(usize, usize, f64)>) {
        let n = self.terms.len();
        let budget = (self.docs.len() / 4).max(6);
        let mut parent: Vec<usize> = (0..n).collect();
        let mut weight: Vec<usize> = self.terms.iter().map(|v| v.rows.len()).collect();
        for (a, b, _) in edges {
            let u = root(&mut parent, a);
            let v = root(&mut parent, b);
            if u != v && weight[u] + weight[v] <= budget {
                let (lo, hi) = (u.min(v), u.max(v));
                parent[hi] = lo;
                weight[lo] += weight[hi]
            }
        }
        // Size clusters by the union of their documents. A document already on
        // a shard costs no additional space. The reverse map skips disjoint shards.
        let mut groups = BTreeMap::<usize, Vec<usize>>::new();
        for t in 0..n {
            groups.entry(root(&mut parent, t)).or_default().push(t)
        }
        let mut buckets: Vec<_> = groups
            .into_iter()
            .map(|(r, words)| {
                let mut rows: Vec<usize> = words
                    .iter()
                    .flat_map(|&t| self.terms[t].rows.iter().map(|p| p.row))
                    .collect();
                rows.sort_unstable();
                rows.dedup();
                (r, words, rows)
            })
            .collect();
        buckets.sort_by_key(|(r, _, rows)| (std::cmp::Reverse(rows.len()), *r));
        let mut slots = BTreeSet::<(usize, usize)>::new();
        let mut assigned = vec![Vec::<usize>::new(); self.docs.len()];
        for (_, terms, rows) in buckets {
            let mut common = BTreeMap::<usize, usize>::new();
            for &r in &rows {
                for &shard in &assigned[r] {
                    *common.entry(shard).or_default() += 1;
                }
            }
            let volume = rows.len();
            let best = common
                .into_iter()
                .filter(|&(s, count)| self.shards[s].docs.len() + volume - count <= budget)
                .min_by_key(|&(s, count)| (volume - count, s))
                .map(|(s, _)| s)
                .or_else(|| slots.range((volume, 0)..).next().map(|&(_, s)| s));
            let id = match best {
                Some(s) => {
                    slots.remove(&(budget.saturating_sub(self.shards[s].docs.len()), s));
                    s
                }
                None => {
                    self.shards.push(Shard::default());
                    self.shards.len() - 1
                }
            };
            for &row in &rows {
                if !self.shards[id].docs.contains(&row) {
                    assigned[row].push(id)
                }
            }
            for t in terms {
                self.place(t, id)
            }
            let occupied = self.shards[id].docs.len();
            if occupied < budget {
                slots.insert((budget - occupied, id));
            }
        }
        // At most one extra placement per term, and never over the volume cap.
        for t in 0..n {
            let main = self.terms[t].in_shards[0];
            let mut vote = BTreeMap::new();
            for &(other, w) in &self.terms[t].neighbors {
                let to = self.terms[other].in_shards[0];
                if to != main {
                    *vote.entry(to).or_insert(0.0f64) += w
                }
            }
            let best = vote
                .into_iter()
                .filter(|(s, w)| {
                    if *w < 0.25 || self.terms[t].rows.len() > budget {
                        return false;
                    }
                    let shard = &self.shards[*s];
                    let free = budget.saturating_sub(shard.docs.len());
                    shard.docs.len() <= budget
                        && self.terms[t]
                            .rows
                            .iter()
                            .filter(|p| !shard.docs.contains(&p.row))
                            .take(free + 1)
                            .count()
                            <= free
                })
                .max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)));
            if let Some((id, _)) = best {
                self.place(t, id)
            }
        }
        // Replicas share postings. Retain the document sets for diagnostics.
    }

    fn find(&self, text: &str, kind: u8, related: bool) -> ResultSet {
        let query = split(text);
        let mut terms = BTreeMap::<usize, f64>::new();
        let mut exact = BTreeSet::new();
        for q in query.iter().take(32) {
            if let Some(&id) = self.names.get(q) {
                exact.insert(id);
                terms.insert(id, 1.0);
            } else if q.chars().count() >= 3 {
                let mut prefix_found = false;
                for (_, id) in self
                    .names
                    .range(q.clone()..)
                    .take_while(|(name, _)| name.starts_with(q))
                    .take(24)
                {
                    prefix_found = true;
                    terms.entry(*id).or_insert(0.83);
                    exact.insert(*id);
                }
                if !related || prefix_found || !q.chars().all(char::is_alphabetic) {
                    continue;
                }
                let length = q.chars().count();
                if length >= 4 {
                    if let Some(id) = other_layout(q).and_then(|alt| self.names.get(&alt)) {
                        terms.entry(*id).or_insert(0.94);
                        continue;
                    }
                }
                // Compare a bounded lexical neighborhood only when an ordinary
                // lookup fails. A spelling suggestion never counts as a direct hit.
                if length >= 5 {
                    let prefix: String = q.chars().take(2).collect();
                    let mut suggestions: Vec<_> = self
                        .names
                        .range(prefix.clone()..)
                        .take_while(|(name, _)| name.starts_with(&prefix))
                        .take(1024)
                        .filter(|(name, _)| nearby_word(q, name))
                        .map(|(_, i)| *i)
                        .collect();
                    if suggestions.is_empty() && length <= 30 {
                        leading_edits(&self.names, q, &mut suggestions);
                    }
                    suggestions.sort_by_key(|i| (std::cmp::Reverse(self.terms[*i].rows.len()), *i));
                    suggestions.dedup();
                    for i in suggestions.into_iter().take(3) {
                        terms.entry(i).or_insert(0.65);
                    }
                }
            }
        }
        if related {
            for &t in &exact {
                for &(n, w) in &self.terms[t].neighbors {
                    let factor = w * 0.52;
                    let item = terms.entry(n).or_default();
                    if factor > *item {
                        *item = factor
                    }
                }
            }
        }
        let norm = terms
            .iter()
            .map(|(i, f)| (self.terms[*i].idf * f).powi(2))
            .sum::<f64>()
            .sqrt()
            .max(1e-10);
        // Greedy IDF-weighted cover, breaking equal scores by lower shard ID.
        let mut uncovered: BTreeSet<_> = terms.keys().copied().collect();
        let mut routed = Vec::with_capacity(uncovered.len());
        let mut probes = 0;
        while !uncovered.is_empty() {
            let mut gains = BTreeMap::new();
            for &t in &uncovered {
                for &s in &self.terms[t].in_shards {
                    *gains.entry(s).or_insert(0.0f64) += self.terms[t].idf * terms[&t];
                }
            }
            let chosen = gains
                .into_iter()
                .max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)))
                .unwrap()
                .0;
            probes += 1;
            uncovered.retain(|t| match self.shards[chosen].terms.get(t) {
                Some(found) => {
                    routed.push(*found);
                    false
                }
                None => true,
            });
        }
        // Accumulate contributions directly from the selected posting lists.
        // The temporary slot table maps a document to its one candidate entry.
        routed.sort_unstable();
        let mut slots = vec![usize::MAX; self.docs.len()];
        let mut hits = Vec::new();
        for t in routed {
            let term = &self.terms[t];
            let weight = terms[&t];
            let direct = exact.contains(&t);
            let idf = term.idf;
            for posting in &term.rows {
                let row = posting.row;
                let doc = &self.docs[row];
                if kind != 0 && doc.kind != kind {
                    continue;
                }
                if slots[row] == usize::MAX {
                    slots[row] = hits.len();
                    hits.push(Hit {
                        row,
                        score: 0.,
                        similarity: 0.,
                        exact: 0,
                    });
                }
                let candidate = &mut hits[slots[row]];
                let f = posting.count as f64;
                if direct {
                    candidate.exact += 1;
                    candidate.score += idf * 2.2 * f
                        / (f + 1.2 * (0.25 + 0.75 * doc.length as f64 / self.average));
                }
                let tf = if posting.count == 1 {
                    1.0
                } else {
                    1.0 + f.ln()
                };
                candidate.similarity += tf * idf * idf * weight;
            }
        }
        hits.retain_mut(|hit| {
            let doc = &self.docs[hit.row];
            hit.similarity /= norm * doc.norm;
            hit.score += hit.similarity * 1.55;
            hit.exact > 0 || (hit.similarity >= 0.055 && doc.kind != 4 && doc.kind != 5)
        });
        let matched = hits.len();
        let compare = |a: &Hit, b: &Hit| {
            (b.exact > 0)
                .cmp(&(a.exact > 0))
                .then(b.score.total_cmp(&a.score))
                .then(a.row.cmp(&b.row))
        };
        if matched > 48 {
            hits.select_nth_unstable_by(48, compare);
            hits.truncate(48);
        }
        hits.sort_unstable_by(compare);
        ResultSet {
            hits,
            probes,
            matched,
        }
    }
}

// Bounded, synchronous host interface. Each space gets its own instance.
thread_local! {
 static INPUT:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
 static OUTPUT:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
 static INDEX:RefCell<Index>=RefCell::new(Index::default());
}
#[no_mangle]
pub extern "C" fn reserve(size: usize) -> *mut u8 {
    INPUT.with(|buf| {
        let mut b = buf.borrow_mut();
        b.resize(size, 0);
        b.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn build(count: usize) -> usize {
    INPUT.with(|b| {
        INDEX.with(|index| {
            let input = b.borrow();
            let records = std::str::from_utf8(&input).unwrap_or("");
            let data = Index::build(records, count);
            let n = data.docs.len();
            *index.borrow_mut() = data;
            n
        })
    })
}
#[no_mangle]
pub extern "C" fn find(kind: u8, related: u8) -> *const u8 {
    INPUT.with(|b| {
        INDEX.with(|index| {
            OUTPUT.with(|output| {
                let idx = index.borrow();
                let input = b.borrow();
                let result = idx.find(
                    std::str::from_utf8(&input).unwrap_or(""),
                    kind,
                    related != 0,
                );
                let mut out = output.borrow_mut();
                out.clear();
                let mut add = |value: usize| out.extend_from_slice(&(value as u32).to_le_bytes());
                add(idx.shards.len());
                add(result.probes);
                add(result.matched);
                add(result.hits.len());
                add(idx.graph_sets);
                for hit in result.hits {
                    add(hit.row);
                    add(hit.exact);
                    add((hit.score * 10000.0) as usize);
                    add((hit.similarity * 10000.0) as usize)
                }
                out.as_ptr()
            })
        })
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn correlation() {
        assert!((npmi(20, 4, 8, 2) - (1.25f64.ln() / 10f64.ln())).abs() < 1e-10);
        assert_eq!(npmi(17, 17, 17, 17), 0.0);
    }
    #[test]
    fn full_cover() {
        let mut data = String::new();
        for n in 0..350 {
            data.push_str(&format!(
                "1\twide star{} planet{} unique{} notes\n",
                n % 30,
                n % 12,
                n
            ))
        }
        let index = Index::build(&data, 0);
        assert!(index.shards.len() > 3);
        for t in 0..30 {
            let text = format!("star{} planet{}", t, t % 12);
            let result = index.find(&text, 0, false);
            let full = data
                .lines()
                .filter(|line| {
                    line.split_whitespace()
                        .any(|name| text.split(' ').any(|w| w == name))
                })
                .count();
            assert_eq!(full, result.matched);
            assert!(result.probes <= 2);
        }
    }
    #[test]
    fn repeated_terms_and_ties() {
        let data = "1\tblue blue blue\n2\tblue\n".repeat(75);
        let index = Index::build(&data, 0);
        assert_eq!(index.average, 2.0);
        let result = index.find("blue", 0, false);
        assert_eq!(result.matched, 150);
        assert_eq!(result.hits.len(), 48);
        assert!(result
            .hits
            .iter()
            .enumerate()
            .all(|(i, h)| h.row == 2 * i && h.exact == 1));
        let filtered = index.find("blue", 2, false);
        assert_eq!(filtered.matched, 75);
        assert!(filtered
            .hits
            .iter()
            .enumerate()
            .all(|(i, h)| h.row == 2 * i + 1));
    }
    #[test]
    fn local_relationships() {
        let index = Index::build(
            "tripod telescope\ncamp fire\nred moon\n1\tTelescope\n2\ttripod\n3\tcamp fire\n4\tred moon\n",
            3,
        );
        assert_eq!(index.find("telescope", 0, false).hits.len(), 1);
        assert_eq!(index.find("telescope", 0, true).hits[1].row, 1);
        assert_eq!(index.find("tri", 2, true).hits[0].row, 1);
        assert!(index.find("unknown", 0, true).hits.is_empty());
    }
    #[test]
    fn keyboard_and_first_letters() {
        let idx = Index::build(
            "1\tПоезд\n2\tcamera\n3\tconcert\n4\tprofile\n5\tсуббота\n1\tотправление\n",
            0,
        );
        for (text, row) in [
            ("gjtpl", 0),
            ("сфьукф", 1),
            ("сoncert", 2),
            ("ocncert", 2),
            ("kconcert", 2),
            ("oncert", 2),
            ("cocnert", 2),
        ] {
            assert!(idx.find(text, 0, false).hits.is_empty(), "{text}");
            let result = idx.find(text, 0, true);
            assert_eq!(result.hits[0].row, row, "{text}");
            assert_eq!(result.hits[0].exact, 0);
        }
        assert!(idx.find("phofile", 4, true).hits.is_empty());
        assert!(idx.find("ce,,jnf", 5, true).hits.is_empty());
        assert!(idx.find("2025", 0, true).hits.is_empty());
        let exact = Index::build("1\tgjtpl\n1\tпоезд\n", 0);
        assert_eq!(exact.find("gjtpl", 0, true).hits[0].row, 0);
    }
    #[test]
    fn corrected_terms() {
        let idx = Index::build(
            "1\tТёплый вечер на набережной\n2\tTelescope\n1\tMoonrise\n",
            0,
        );
        assert!(idx.find("телефон", 0, true).hits.is_empty());
        assert_eq!(idx.find("теплый", 0, false).hits[0].row, 0);
        assert!(idx.find("телескоп", 0, true).hits.is_empty());
        assert!(idx.find("telescop", 0, false).hits[0].exact > 0);
        for typo in ["telesocpe", "telscope", "telexscope", "telescxpe"] {
            assert!(idx.find(typo, 0, false).hits.is_empty());
            assert_eq!(idx.find(typo, 0, true).hits[0].exact, 0);
        }
        assert_eq!(idx.find("набережнои", 0, true).hits[0].row, 0);
    }
    #[test]
    fn packed_shards_respect_unique_volume() {
        let mut rows = String::new();
        for i in 0..240 {
            rows += &format!(
                "1\tshared scope{} pair{} id{} club{}\n",
                i % 40,
                i % 40,
                i,
                i % 10
            );
        }
        let idx = Index::build(&rows, 0);
        for shard in &idx.shards {
            if shard.docs.len() > 60 {
                assert_eq!(shard.terms.len(), 1);
            }
        }
        for i in 0..40 {
            let result = idx.find(&format!("scope{} pair{}", i, i), 0, false);
            assert_eq!(result.matched, 6);
            assert_eq!(result.probes, 1);
        }
    }
    #[test]
    fn cyrillic() {
        let index = Index::build("1\tТёплый свет звезды\n2\tСВЕТ и тень\n", 0);
        assert_eq!(index.find("свет", 0, false).matched, 2);
    }
}
