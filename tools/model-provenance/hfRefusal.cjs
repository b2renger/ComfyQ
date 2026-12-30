'use strict';
// What a 401 or 403 means, for the two link checkers.
//
// ★ HuggingFace answers 401 for two opposite things (asked without an account,
// 2026-12-30): a gated repo, with `X-Error-Code: GatedRepo`, and a repo that does not
// exist or is private, with no code at all. Taken for one another, a card told people
// to accept the licence of a repo that had been renamed.
//   -> 'gated' | 'norepo' | null (another site's refusal, or a 403 without the code:
//      it says nothing about the link)
function refusal(url, res) {
    if (!/^https?:\/\/([\w-]+\.)*huggingface\.co\//.test(url)) return null;
    if (res.headers.get('x-error-code') === 'GatedRepo') return 'gated';
    return res.status === 401 ? 'norepo' : null;
}
module.exports = { refusal };
