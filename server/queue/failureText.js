// The words for the bare codes ComfyQ writes as a job's `errorReason`, for a
// caller that is not the student page (the MCP server). The page has its own copy
// (client/src/utils/jobDisplay.js, an ES module the server cannot require);
// failureText.test.js fails when the two differ.
'use strict';

const FAILURE_TEXT = {
    'server-restart': 'ComfyQ restarted while this job was running — book it again.',
    'comfyui-process-exited': 'The image engine (ComfyUI) stopped during this job — book it again.',
    'emergency-stop': 'An admin stopped all running jobs.',
    'workflow-unavailable': 'This workflow is no longer available on this machine.',
    'workflow-not-served': 'Cancelled: this workflow stopped being served on this machine before the job could start.',
    'cancelled': 'Cancelled.',
    'interrupted': 'Stopped in ComfyUI itself (its own page or another program) — book it again.',
    'prompt-lost': 'ComfyUI no longer had this job (its queue was cleared, or it restarted) — book it again.',
    'comfyui-unreachable': 'The image engine (ComfyUI) stopped answering during this job — book it again.',
    'dependency-failed': 'Not run: a job whose result it needed failed or was removed.',
    'execution_error': 'ComfyUI reported an error without details — book it again, and tell an admin if it happens again.',
};

function failureText(reason) {
    if (reason == null) return '';
    return FAILURE_TEXT[String(reason).trim()] || String(reason);
}

module.exports = { FAILURE_TEXT, failureText };
