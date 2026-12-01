import gate

# `from gate import *` skips every underscore helper (e.g. _fit_body,
# _trim_variants, _sanitize_openai), which test_gate_trim.py and callers need.
globals().update({k: v for k, v in vars(gate).items()
                  if not k.startswith("__")})

if __name__ == "__main__":
    raise SystemExit(gate.main())
