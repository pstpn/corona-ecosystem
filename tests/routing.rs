// Compiled beside the production engine by evaluate.py. This tool is not linked into the app.
fn main() {
    use std::io::Read;
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text).unwrap();
    let mut lines = text.lines();
    let train = lines.next().unwrap().parse::<usize>().unwrap();
    let count = lines.next().unwrap().parse::<usize>().unwrap();
    let mut inputs = String::new();
    for _ in 0..train {
        inputs.push_str(lines.next().unwrap());
        inputs.push('\n')
    }
    for _ in 0..count {
        inputs.push_str("1\t");
        inputs.push_str(lines.next().unwrap());
        inputs.push('\n')
    }
    let idx = Index::build(&inputs, train);
    // Build the reference independently from the original documents.
    let reference: Vec<Vec<(usize, usize)>> = inputs
        .lines()
        .skip(train)
        .map(|line| {
            let mut by_term = BTreeMap::new();
            for name in split(line.split_once('\t').unwrap().1) {
                *by_term.entry(idx.names[&name]).or_insert(0usize) += 1;
            }
            by_term.into_iter().collect()
        })
        .collect();
    let mut total = 0;
    for (row, words) in reference.iter().enumerate() {
        let length: usize = words.iter().map(|(_, n)| *n).sum();
        let norm = words
            .iter()
            .map(|(i, f)| ((1.0 + (*f as f64).ln()) * idx.terms[*i].idf).powi(2))
            .sum::<f64>()
            .sqrt()
            .max(1e-10);
        assert_eq!(length, idx.docs[row].length);
        assert!((norm - idx.docs[row].norm).abs() < 1e-9);
        total += length;
    }
    assert_eq!(idx.average, (total as f64 / count.max(1) as f64).max(1.0));
    let replicated: usize = idx.shards.iter().map(|s| s.docs.len()).sum();
    let largest = idx.shards.iter().map(|s| s.docs.len()).max().unwrap_or(0);
    let placements: usize = idx.terms.iter().map(|t| t.in_shards.len()).sum();
    println!(
        "{} {} {} {} {} {}",
        idx.shards.len(),
        idx.names.len(),
        idx.graph_sets,
        replicated,
        largest,
        placements
    );
    // Compare the routed ranking with a direct scan of all documents.
    for query in lines {
        let words: BTreeSet<_> = split(query)
            .into_iter()
            .take(32)
            .filter(|v| idx.names.contains_key(v))
            .collect();
        let known = words.iter().map(|s| idx.names[s]).collect::<BTreeSet<_>>();
        let phrase = words.into_iter().collect::<Vec<_>>().join(" ");
        let answer = idx.find(&phrase, 0, false);
        let norm = known
            .iter()
            .map(|&i| idx.terms[i].idf.powi(2))
            .sum::<f64>()
            .sqrt()
            .max(1e-10);
        let mut ranked = Vec::new();
        for (id, doc) in idx.docs.iter().enumerate() {
            let mut bm25 = 0.0;
            let mut dot = 0.0;
            for &(t, tf) in &reference[id] {
                if !known.contains(&t) {
                    continue;
                }
                let f = tf as f64;
                let idf = idx.terms[t].idf;
                bm25 += idf * 2.2 * f / (f + 1.2 * (0.25 + 0.75 * doc.length as f64 / idx.average));
                dot += (1. + f.ln()) * idf * idf;
            }
            if dot > 0.0 {
                ranked.push((id, bm25 + dot / (norm * doc.norm) * 1.55))
            }
        }
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        assert_eq!(ranked.len(), answer.matched, "candidate count mismatch");
        assert!(
            ranked
                .iter()
                .take(48)
                .map(|p| p.0)
                .eq(answer.hits.iter().map(|h| h.row)),
            "ranking mismatch"
        );
        println!("{}\t{}\t{}", answer.probes, answer.matched, phrase);
    }
}
