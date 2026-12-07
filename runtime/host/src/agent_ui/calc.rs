//! The `calc` grammar (design §6.1), parsed only: the Host checks that an
//! agent's expression is one before a surface is kept, and the desktop
//! (`clients/desktop/src/agent-ui/calc.ts`) evaluates it. Both pass the
//! shared vectors in `fixtures/calc_vectors.json`.

/// The longest expression a surface may hold.
pub const MAX_EXPRESSION: usize = 1000;
/// How deep parentheses, ternaries, calls and signs may nest.
pub const MAX_NESTING: usize = 32;

const FUNCTIONS: &[&str] = &[
    "min", "max", "round", "floor", "ceil", "abs", "pow", "sqrt", "exp", "ln", "log10",
];
const CONSTANTS: &[&str] = &["pi", "e"];
const OPS: &[&str] = &[
    "==", "!=", "<=", ">=", "&&", "||", "+", "-", "*", "/", "%", "^", "(", ")", ",", "?", ":", "<",
    ">", "!",
];

/// Why an expression isn't one `calc` takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcRefusal {
    pub message: String,
}

fn refuse(message: impl Into<String>) -> CalcRefusal {
    CalcRefusal {
        message: message.into(),
    }
}

#[derive(Debug, PartialEq)]
enum Token<'a> {
    Num,
    Str,
    Name(&'a str),
    Op(&'static str),
}

fn tokenize(src: &str) -> Result<Vec<Token<'_>>, CalcRefusal> {
    let bytes = src.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < src.len() {
        let c = src[i..].chars().next().unwrap();
        if c.is_whitespace() {
            i += c.len_utf8();
        } else if c.is_ascii_digit() {
            i += bytes[i..].iter().take_while(|b| b.is_ascii_digit()).count();
            if bytes.get(i) == Some(&b'.') && bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
                i += 1 + bytes[i + 1..]
                    .iter()
                    .take_while(|b| b.is_ascii_digit())
                    .count();
            }
            if matches!(bytes.get(i), Some(b'e' | b'E')) {
                let sign = usize::from(matches!(bytes.get(i + 1), Some(b'+' | b'-')));
                if bytes.get(i + 1 + sign).is_some_and(u8::is_ascii_digit) {
                    i += 1 + sign;
                    i += bytes[i..].iter().take_while(|b| b.is_ascii_digit()).count();
                }
            }
            out.push(Token::Num);
        } else if c.is_ascii_alphabetic() || c == '_' {
            let len = bytes[i..]
                .iter()
                .take_while(|b| b.is_ascii_alphanumeric() || **b == b'_')
                .count();
            out.push(Token::Name(&src[i..i + len]));
            i += len;
        } else if c == '\'' || c == '"' {
            i += 1;
            loop {
                match bytes.get(i) {
                    None => return Err(refuse("A string is not closed.")),
                    Some(b'\\') => i += 2,
                    Some(b) if *b == c as u8 => break,
                    Some(_) => i += 1,
                }
            }
            i += 1;
            out.push(Token::Str);
        } else if let Some(op) = OPS.iter().find(|op| src[i..].starts_with(**op)) {
            out.push(Token::Op(op));
            i += op.len();
        } else {
            return Err(refuse(format!("\"{c}\" is not part of a calc expression.")));
        }
    }
    Ok(out)
}

const LEVELS: &[&[&str]] = &[
    &["||"],
    &["&&"],
    &["==", "!=", "<", "<=", ">", ">="],
    &["+", "-"],
    &["*", "/", "%"],
];

struct Parser<'a, 'n> {
    tokens: Vec<Token<'a>>,
    i: usize,
    depth: usize,
    names: &'n [&'n str],
}

impl<'a> Parser<'a, '_> {
    fn op(&self, ops: &[&str]) -> bool {
        matches!(self.tokens.get(self.i), Some(Token::Op(op)) if ops.contains(op))
    }

    fn expect(&mut self, op: &str) -> Result<(), CalcRefusal> {
        if !self.op(&[op]) {
            return Err(refuse(format!("Expected \"{op}\".")));
        }
        self.i += 1;
        Ok(())
    }

    fn nested(
        &mut self,
        f: impl FnOnce(&mut Self) -> Result<(), CalcRefusal>,
    ) -> Result<(), CalcRefusal> {
        self.depth += 1;
        if self.depth > MAX_NESTING {
            return Err(refuse(format!("Nested more than {MAX_NESTING} deep.")));
        }
        f(self)?;
        self.depth -= 1;
        Ok(())
    }

    fn cond(&mut self) -> Result<(), CalcRefusal> {
        self.binary(0)?;
        if !self.op(&["?"]) {
            return Ok(());
        }
        self.i += 1;
        self.nested(|p| {
            p.cond()?;
            p.expect(":")?;
            p.cond()
        })
    }

    fn binary(&mut self, level: usize) -> Result<(), CalcRefusal> {
        if level == LEVELS.len() {
            return self.unary();
        }
        self.binary(level + 1)?;
        while self.op(LEVELS[level]) {
            self.i += 1;
            self.binary(level + 1)?;
        }
        Ok(())
    }

    fn unary(&mut self) -> Result<(), CalcRefusal> {
        if !self.op(&["-", "!"]) {
            return self.power();
        }
        self.i += 1;
        self.nested(|p| p.unary())
    }

    fn power(&mut self) -> Result<(), CalcRefusal> {
        self.primary()?;
        if self.op(&["^"]) {
            self.i += 1;
            self.unary()?;
        }
        Ok(())
    }

    fn primary(&mut self) -> Result<(), CalcRefusal> {
        let Some(token) = self.tokens.get(self.i) else {
            return Err(refuse("The expression ends too soon."));
        };
        self.i += 1;
        match *token {
            Token::Num | Token::Str => Ok(()),
            Token::Op("(") => self.nested(|p| {
                p.cond()?;
                p.expect(")")
            }),
            Token::Name(name) if self.op(&["("]) => {
                if !FUNCTIONS.contains(&name) {
                    return Err(refuse(format!("{name} is not a calc function.")));
                }
                self.i += 1;
                self.nested(|p| {
                    if !p.op(&[")"]) {
                        p.cond()?;
                        while p.op(&[","]) {
                            p.i += 1;
                            p.cond()?;
                        }
                    }
                    p.expect(")")
                })
            }
            Token::Name(name) => {
                if FUNCTIONS.contains(&name) {
                    Err(refuse(format!("{name} is a function; call it with ( ).")))
                } else if self.names.contains(&name) || CONSTANTS.contains(&name) {
                    Ok(())
                } else {
                    Err(refuse(format!(
                        "{name} is not one of this calc's values; pass it as an arg."
                    )))
                }
            }
            Token::Op(op) => Err(refuse(format!("Unexpected \"{op}\"."))),
        }
    }
}

/// Checks `expr` is a `calc` expression over the values `names` (the call's
/// other args, plus a `series` loop variable) and the constants `pi`, `e`.
pub fn parse(expr: &str, names: &[&str]) -> Result<(), CalcRefusal> {
    if expr.len() > MAX_EXPRESSION {
        return Err(refuse(format!("Longer than {MAX_EXPRESSION} characters.")));
    }
    let mut parser = Parser {
        tokens: tokenize(expr)?,
        i: 0,
        depth: 0,
        names,
    };
    parser.cond()?;
    if parser.i < parser.tokens.len() {
        return Err(refuse("Unexpected text after the expression."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn shared_vectors_parse_and_refuse() {
        let vectors: Value =
            serde_json::from_str(include_str!("fixtures/calc_vectors.json")).unwrap();
        for v in vectors["values"].as_array().unwrap() {
            let expr = v["expr"].as_str().unwrap();
            let names: Vec<&str> = v["args"]
                .as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect();
            assert!(parse(expr, &names).is_ok(), "{expr} should parse");
        }
        for r in vectors["refuses"].as_array().unwrap() {
            let expr = r["expr"].as_str().unwrap();
            assert!(
                parse(expr, &[]).is_err(),
                "{expr} should be refused ({})",
                r["why"]
            );
        }
    }

    #[test]
    fn a_refusal_says_why() {
        let refusal = parse("rate * years", &["rate"]).unwrap_err();
        assert!(refusal.message.contains("years"), "{}", refusal.message);
    }
}
