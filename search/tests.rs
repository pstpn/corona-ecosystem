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
