// One way to save a file, for every download button of the results.
import { getDownloadUrl, fileName } from './api';

// In Discovery the page may not fetch a machine's file itself: its main process does
// (src/discovery/view.jsx). Then every button hands the address over and starts nothing.
let elsewhere = null;
export const saveElsewhere = (fn) => { elsewhere = fn; };

/** True when the file was handed over: a link that was clicked must then not be followed. */
export const handedOver = (file) => {
    if (elsewhere) elsewhere(file);
    return !!elsewhere;
};

export function saveAs(href, name) {
    const link = document.createElement('a');
    link.href = href;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

export function saveFile(file) {
    if (file && !handedOver(file)) saveAs(getDownloadUrl(file), fileName(file));
}
