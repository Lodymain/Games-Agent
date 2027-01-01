use std::io::{self, Read};

#[derive(Debug, PartialEq)]
struct Metrics {
    lines: usize,
    characters: usize,
    words: usize,
    functions: usize,
}

fn metrics(source: &str) -> Metrics {
    Metrics {
        lines: source.lines().count(),
        characters: source.chars().count(),
        words: source.split_whitespace().count(),
        // This is deliberately a lightweight lexical count, not a parser.
        functions: source
            .lines()
            .filter(|line| line.trim_start().starts_with("fn "))
            .count(),
    }
}

fn main() {
    let mut input = Vec::new();
    if io::stdin().read_to_end(&mut input).is_err() {
        println!("{{\"error\":\"Could not read source input.\"}}");
        return;
    }
    let source = String::from_utf8_lossy(&input);
    let result = metrics(&source);
    println!(
        "{{\"lines\":{},\"characters\":{},\"words\":{},\"functions\":{}}}",
        result.lines, result.characters, result.words, result.functions
    );
}

#[cfg(test)]
mod tests {
    use super::metrics;

    #[test]
    fn counts_static_source_metrics() {
        let result = metrics("fn main() {\n    println!(\"hello\");\n}\n");
        assert_eq!(result.lines, 3);
        assert_eq!(result.words, 5);
        assert_eq!(result.functions, 1);
        assert!(result.characters > 0);
    }

    #[test]
    fn empty_input_has_zero_metrics() {
        assert_eq!(
            metrics(""),
            super::Metrics {
                lines: 0,
                characters: 0,
                words: 0,
                functions: 0,
            }
        );
    }
}
