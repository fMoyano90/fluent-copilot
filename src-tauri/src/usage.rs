use serde::Serialize;

pub(crate) const MAX_SAFE_TOKENS: u64 = 9_007_199_254_740_991;

#[derive(Serialize, Copy, Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct TokenUsage {
    pub(crate) input_tokens: u64,
    pub(crate) output_tokens: u64,
}

impl TokenUsage {
    pub(crate) fn from_response(response: &serde_json::Value) -> Option<Self> {
        let usage = response.get("usage")?;
        let input_tokens = usage.get("input_tokens")?.as_u64()?;
        let output_tokens = usage.get("output_tokens")?.as_u64()?;
        (input_tokens <= MAX_SAFE_TOKENS && output_tokens <= MAX_SAFE_TOKENS).then_some(Self {
            input_tokens,
            output_tokens,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_usage_including_zero_max_and_extras() {
        assert_eq!(
            TokenUsage::from_response(&serde_json::json!({
                "usage": {
                    "input_tokens": 12,
                    "output_tokens": 3,
                    "input_tokens_details": {"cached_tokens": 7},
                    "output_tokens_details": {"reasoning_tokens": 2},
                    "total_tokens": 15
                }
            })),
            Some(TokenUsage {
                input_tokens: 12,
                output_tokens: 3,
            })
        );
        assert_eq!(
            TokenUsage::from_response(&serde_json::json!({
                "usage": {"input_tokens": 0, "output_tokens": 0}
            })),
            Some(TokenUsage::default())
        );
        assert_eq!(
            TokenUsage::from_response(&serde_json::json!({
                "usage": {
                    "input_tokens": MAX_SAFE_TOKENS,
                    "output_tokens": MAX_SAFE_TOKENS
                }
            })),
            Some(TokenUsage {
                input_tokens: MAX_SAFE_TOKENS,
                output_tokens: MAX_SAFE_TOKENS,
            })
        );
    }

    #[test]
    fn skips_absent_or_malformed_usage() {
        for response in [
            serde_json::json!({}),
            serde_json::json!({"usage": null}),
            serde_json::json!({"usage": []}),
            serde_json::json!({"usage": "12"}),
            serde_json::json!({"usage": {"input_tokens": 12}}),
            serde_json::json!({"usage": {"output_tokens": 3}}),
            serde_json::json!({"usage": {"input_tokens": -1, "output_tokens": 3}}),
            serde_json::json!({"usage": {"input_tokens": 12, "output_tokens": -1}}),
            serde_json::json!({"usage": {"input_tokens": 1.5, "output_tokens": 3}}),
            serde_json::json!({"usage": {"input_tokens": 12, "output_tokens": "3"}}),
            serde_json::json!({"usage": {"input_tokens": null, "output_tokens": 3}}),
            serde_json::json!({"usage": {"input_tokens": true, "output_tokens": 3}}),
            serde_json::json!({"usage": {"input_tokens": MAX_SAFE_TOKENS + 1, "output_tokens": 3}}),
            serde_json::json!({"usage": {"input_tokens": 12, "output_tokens": MAX_SAFE_TOKENS + 1}}),
            serde_json::json!({"usage": {"input_tokens": u64::MAX, "output_tokens": 0}}),
            serde_json::json!({"usage": {"input_tokens": 0, "output_tokens": 1e20}}),
            serde_json::json!("not an object"),
        ] {
            assert_eq!(TokenUsage::from_response(&response), None, "{response}");
        }
    }

    #[test]
    fn serializes_only_the_two_token_counts() {
        assert_eq!(
            serde_json::to_value(TokenUsage {
                input_tokens: 12,
                output_tokens: 3,
            })
            .unwrap(),
            serde_json::json!({"input_tokens": 12, "output_tokens": 3})
        );
    }
}
