//! The command line and the environment of a new process, in the form that Windows takes them. Nothing here asks the system,
//! so the tests run everywhere.
use std::collections::BTreeMap;

/// Windows takes no more, with the zero at the end.
const LONGEST: usize = 32_767;
const QUOTE: u16 = b'"' as u16;
const BACKSLASH: u16 = b'\\' as u16;

/// Windows gives a program one line, and the program itself takes it apart. Node does so by the rules of the C runtime, where a
/// backslash means something only before a quotation mark. None for what no such line can hold.
pub fn command_line(program: &[u16], args: &[Vec<u16>]) -> Option<Vec<u16>> {
    if program.is_empty() || program.contains(&QUOTE) {
        return None;
    }
    let mut line = vec![QUOTE];
    line.extend_from_slice(program);
    line.push(QUOTE);
    for arg in args {
        line.push(b' ' as u16);
        line.push(QUOTE);
        let mut backslashes = 0;
        for &unit in arg {
            if unit == BACKSLASH {
                backslashes += 1;
            } else {
                if unit == QUOTE {
                    line.extend(std::iter::repeat_n(BACKSLASH, backslashes + 1));
                }
                backslashes = 0;
            }
            line.push(unit);
        }
        // They stand before the mark that ends the argument.
        line.extend(std::iter::repeat_n(BACKSLASH, backslashes));
        line.push(QUOTE);
    }
    if line.contains(&0) {
        return None;
    }
    line.push(0);
    (line.len() <= LONGEST).then_some(line)
}

/// `NAME=value` with a zero after each and one more at the end, sorted without regard to case, as Windows wants it. Of two names
/// that differ only in case the later one counts, because to Windows they are the same.
pub fn environment(values: impl IntoIterator<Item = (Vec<u16>, Vec<u16>)>) -> Option<Vec<u16>> {
    let mut sorted = BTreeMap::new();
    for (name, value) in values {
        // Windows itself has some with a `=` in front, such as the folder of each drive.
        let equals = |units: &[u16]| units.contains(&(b'=' as u16));
        if name.is_empty() || equals(&name[1..]) || name.contains(&0) || value.contains(&0) {
            return None;
        }
        let upper: Vec<u16> = name.iter().map(|&unit| upper(unit)).collect();
        sorted.insert(upper, (name, value));
    }
    let mut block = Vec::new();
    for (name, value) in sorted.into_values() {
        block.extend(name);
        block.push(b'=' as u16);
        block.extend(value);
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    Some(block)
}

fn upper(unit: u16) -> u16 {
    u8::try_from(unit).map_or(unit, |byte| byte.to_ascii_uppercase().into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }
    /// The rules of the C runtime, as Microsoft writes them down, read the other way round.
    fn taken_apart(line: &[u16]) -> Vec<String> {
        let line = String::from_utf16(line.strip_suffix(&[0]).unwrap()).unwrap();
        let (program, mut rest) = line[1..].split_once('"').unwrap();
        let mut found = vec![program.to_owned()];
        while let Some(text) = rest.strip_prefix(' ') {
            let (mut arg, mut quoted, mut at) = (String::new(), false, 0);
            let chars: Vec<char> = text.chars().collect();
            while at < chars.len() && (quoted || chars[at] != ' ') {
                let slashes = chars[at..].iter().take_while(|c| **c == '\\').count();
                at += slashes;
                let mark = chars.get(at) == Some(&'"');
                arg.extend(std::iter::repeat_n(
                    '\\',
                    if mark { slashes / 2 } else { slashes },
                ));
                if mark {
                    if slashes % 2 == 1 {
                        arg.push('"');
                    } else {
                        quoted = !quoted;
                    }
                    at += 1;
                } else if slashes == 0 {
                    arg.push(chars[at]);
                    at += 1;
                }
            }
            assert!(!quoted);
            found.push(arg);
            let used: usize = chars[..at].iter().map(|c| c.len_utf8()).sum();
            rest = &text[used..];
        }
        assert_eq!(rest, "");
        found
    }

    #[test]
    fn every_argument_arrives_as_it_was_given() {
        let args = [
            r"C:\Users\Some Body\AppData\Local\Solum\daemon\server.js",
            "",
            r"C:\ends with one\",
            r"two\\",
            r#"a "quoted" word"#,
            r#"\""#,
            r#"\\"\\"#,
            "tab\tand\nline",
            "한국어 🔑",
            "--flag=x y",
        ];
        let given: Vec<_> = args.iter().map(|arg| wide(arg)).collect();
        let line = command_line(&wide(r"C:\Program Files\Solum\node.exe"), &given).unwrap();
        let mut whole = vec![r"C:\Program Files\Solum\node.exe"];
        whole.extend(args);
        assert_eq!(taken_apart(&line), whole);
        assert_eq!(
            command_line(&wide(r"C:\n.exe"), &[wide(r"a\")]),
            Some(wide("\"C:\\n.exe\" \"a\\\\\"\0"))
        );
    }

    #[test]
    fn what_no_line_can_hold_is_refused() {
        assert_eq!(command_line(&[], &[]), None);
        assert_eq!(command_line(&wide(r#"C:\a".exe"#), &[]), None);
        assert_eq!(command_line(&wide("C:\\a\0.exe"), &[]), None);
        assert_eq!(command_line(&wide(r"C:\a.exe"), &[wide("a\0b")]), None);
        let room = LONGEST - command_line(&wide("a"), &[vec![]]).unwrap().len();
        assert!(command_line(&wide("a"), &[vec![65; room]]).is_some());
        assert!(command_line(&wide("a"), &[vec![65; room + 1]]).is_none());
    }

    #[test]
    fn the_environment_is_sorted_and_has_each_name_once() {
        let of = |pairs: &[(&str, &str)]| {
            environment(
                pairs
                    .iter()
                    .map(|(name, value)| (wide(name), wide(value)))
                    .collect::<Vec<_>>(),
            )
        };
        assert_eq!(
            of(&[
                ("windir", r"C:\Windows"),
                ("Path", "first"),
                ("=C:", r"C:\x"),
                ("PATH", "a=b;c"),
                ("empty", ""),
            ]),
            Some(wide(
                "=C:=C:\\x\0empty=\0PATH=a=b;c\0windir=C:\\Windows\0\0"
            ))
        );
        assert_eq!(of(&[]), Some(vec![0, 0]));
        for bad in [("", "x"), ("A=B", "x"), ("A\0", "x"), ("A", "x\0B=y")] {
            assert_eq!(of(&[bad]), None, "{bad:?}");
        }
    }
}
