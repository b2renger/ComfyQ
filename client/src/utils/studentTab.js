// The student page opens in its own tab when the admin serves a card, so the
// admin panel stays open where it was (owner, 2026-12-10). Before that,
// "Activate & serve" sent the admin tab itself to /user.
//
// ★ A NAMED target: serving again, or serving another card, reuses the same
// student tab instead of piling up a new one each time.
// ★ A popup blocker lets window.open through only inside the click itself, so
// the tab is reserved synchronously (reserveStudentTab) and sent to the
// student page once the server is ready for it (send / fail / release).
import { SERVER_URL } from './api';

export const STUDENT_TAB = 'comfyq-student';

export const studentUrl = (workflowId) =>
    workflowId ? `/user?workflow=${encodeURIComponent(workflowId)}` : '/user';

const message = (tab, title, text, colour = '#888') => {
    try {
        tab.document.title = title;
        tab.document.body.innerHTML = '';
        const p = tab.document.createElement('p');
        p.style.cssText = `font:15px sans-serif;padding:2rem;color:${colour};max-width:46rem;line-height:1.5`;
        p.textContent = text;
        tab.document.body.appendChild(p);
    } catch { /* the tab went elsewhere already */ }
};

// Call from the click handler, before any await. Returns a handle whose
// methods are safe to call whether or not the browser gave us a tab.
export function reserveStudentTab(workflowId) {
    let tab = null;
    let fresh = false;
    try {
        tab = window.open('', STUDENT_TAB);
        // An existing student tab keeps its page until we navigate it; only a
        // tab we just opened is blank and gets the waiting message.
        fresh = !!tab && (() => { try { return tab.location.href === 'about:blank'; } catch { return false; } })();
        if (fresh) message(tab, 'Starting ComfyQ…', `Starting to serve “${workflowId}”… this tab opens the student page by itself when the server is ready.`);
    } catch { tab = null; }
    return {
        blocked: !tab,
        send() {
            const url = studentUrl(workflowId);
            if (tab && !tab.closed) tab.location = url;
            else window.open(url, STUDENT_TAB);
        },
        fail(reason) {
            if (tab && !tab.closed && fresh) message(tab, 'Not serving', `“${workflowId}” is not being served: ${reason}. See the admin panel.`, '#c33');
        },
        // The request was refused before anything changed: close a tab we
        // opened, leave a student tab that was already there alone.
        release() {
            if (tab && !tab.closed && fresh) { try { tab.close(); } catch { /* ignore */ } }
        },
    };
}

// After "Activate & serve" from admin mode the server exits and comes back in
// student mode; a boot that resumes serving listens only once ComfyUI is up,
// so this can take a while. Resolves 'student' when it answers so, 'admin'
// when it came back WITHOUT serving (it went away, then answered admin twice:
// the boot refused, see the serve error at the top of the admin panel), or
// 'timeout'. Before the restart it still answers 'admin'; that alone is not a
// failure, the server simply has not exited yet.
export async function waitForStudentMode({ timeoutMs = 6 * 60 * 1000, everyMs = 1500 } = {}) {
    const started = Date.now();
    let wentAway = false;
    let adminAfter = 0;
    while (Date.now() - started < timeoutMs) {
        await new Promise(ok => setTimeout(ok, everyMs));
        try {
            const res = await fetch(`${SERVER_URL}/admin/mode`, { cache: 'no-store' });
            if (!res.ok) { wentAway = true; continue; }
            const { mode } = await res.json();
            if (mode === 'student') return 'student';
            if (wentAway && ++adminAfter >= 2) return 'admin';
        } catch {
            wentAway = true;
        }
    }
    return 'timeout';
}
