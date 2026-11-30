import io
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import gate as g
except ImportError:
    import nine_gate as g


def undefined_globals(path):
    import builtins
    import symtable
    src = open(path, encoding="utf-8-sig").read()
    top = symtable.symtable(src, path, "exec")
    defined = set()
    for s in top.get_symbols():
        if (s.is_assigned() or s.is_imported() or s.is_parameter()
                or s.is_namespace()):
            defined.add(s.get_name())
    builtin = set(dir(builtins))
    missing = set()

    def walk(t):
        for s in t.get_symbols():
            if s.is_global() and s.is_referenced():
                n = s.get_name()
                if n.startswith("__") and n.endswith("__"):
                    continue
                if n not in defined and n not in builtin:
                    missing.add((t.get_name(), n))
        for c in t.get_children():
            walk(c)

    walk(top)
    return missing


def body(msgs, system=True):
    o = {"model": "a/deepseek-v4.1-flash:free", "max_tokens": 512,
         "messages": msgs}
    if system:
        o["messages"] = [{"role": "system", "content": "sys"}] + msgs
    return json.dumps(o).encode()


def main():
    miss = undefined_globals(g.__file__)
    assert not miss, "undefined globals: %s" % sorted(miss)[:10]
    if hasattr(g, "_clean_proxy"):
        assert g._clean_proxy("1.2.3.4:8080::") == "1.2.3.4:8080"
        assert g._clean_proxy("bad") == ""
    assert isinstance(g.pool_proxy(), str)
    assert not g._up_allowed("zz/x", {"a", "cn"})
    assert g._up_allowed("a/x", {"a", "cn"})
    assert g._up_allowed("bare-model", {"a"})
    assert g.up_fb_prefix() == "" or "/" not in g.up_fb_prefix()
    src = open(g.__file__, encoding="utf-8").read()
    seg = src[src.find("def _pool_proxy("):src.find("def _stream_anthropic(")]
    assert "_direct_fallback(method, path, b2," in seg, "fallback phai dung body da cat (b2)"
    assert 'len(body or b"") > 3900000' not in seg, "size check phai dung b2"
    big = [{"role": "user", "content": "x" * 50000},
           {"role": "assistant", "content": "y" * 50000,
            "tool_calls": [{"id": "1", "type": "function",
                            "function": {"name": "f", "arguments": "{}"}}]},
           {"role": "tool", "tool_call_id": "1",
            "content": [{"type": "text", "text": "z" * 80000}]},
           {"role": "assistant", "content": "ok"},
           {"role": "user", "content": "cau hoi cuoi"}]
    b = body(big)
    vars_ = g._trim_variants(b)
    assert vars_, "ladder phai co it nhat 1 phien ban nho hon"
    sizes = [len(b)] + [len(v) for _, v in vars_]
    assert sizes == sorted(sizes, reverse=True), sizes
    for lbl, v in vars_:
        o = json.loads(v)
        msgs = o["messages"]
        if lbl.startswith("history keep") or lbl == "chi turn cuoi":
            assert not any(m.get("tool_calls") for m in msgs), lbl
            assert not any(m.get("role") == "tool" for m in msgs), lbl
        assert msgs[-1]["role"] == "user", lbl
    assert json.loads(vars_[-1][1])["messages"][-1]["content"] == "cau hoi cuoi"

    mb = g._minimal_body(b)
    o = json.loads(mb)
    assert len(o["messages"]) == 2 and o["messages"][-1]["role"] == "user"

    o = json.loads(g._soft_openai("m", False, g.SOFT_BLOCK))
    assert o["choices"][0]["message"]["content"] == g.SOFT_BLOCK
    o = json.loads(g._soft_anthropic("m", False, g.SOFT_BLOCK))
    assert o["content"][0]["text"] == g.SOFT_BLOCK
    assert hasattr(g.Gate, "_fail")
    assert not hasattr(g, "SOFT_TEXT")
    _src = io.open(g.__file__, encoding="utf-8-sig").read()
    _bad = ("Gateway " + "dang qua tai", "network dang " + "cooldown",
            "het key " + "tam thoi", "ca hai " + "network")
    for _t in _bad:
        assert _t not in _src, _t

    huge = body([{"role": "user", "content": "x" * 100000},
                 {"role": "assistant", "content": "y" * 100000},
                 {"role": "user", "content": "cau hoi cuoi"}])
    assert len(huge) < 3900000
    fit = g._fit_body(huge, 50000)
    assert len(fit) <= 50000, len(fit)
    assert json.loads(fit)["messages"][-1]["role"] == "user"

    o = g._sanitize_openai({"messages": [
        {"role": "assistant", "tool_calls": [
            {"id": "", "type": "function", "function": {"name": ""}},
            {"id": "c1", "type": "function", "function": {"name": "read"}},
        ]},
        {"role": "tool", "tool_call_id": "ghost", "content": "x"},
        {"role": "tool", "tool_call_id": "c1", "content": "ok"},
        {"role": "user", "content": "hi"},
    ]})
    m = o["messages"]
    assert m[0]["tool_calls"] and m[0]["tool_calls"][0]["function"]["name"] == "read"
    assert all(x.get("tool_call_id") == "c1" for x in m if x["role"] == "tool")

    if g.v6_addrs():
        a1 = g.v6_take()
        a2 = g.v6_take()
        assert a1 and a2 and a1 != a2, (a1, a2)

    print("OK: %d phien ban cat, %s -> %s" %
          (len(vars_), len(b), sizes[-1]))


if __name__ == "__main__":
    main()
