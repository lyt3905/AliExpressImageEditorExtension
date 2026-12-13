// Preserve bookmarked task links after moving the controls to Options.
const target = new URL(chrome.runtime.getURL('options/index.html'));
const id = new URLSearchParams(location.search).get('id');
if (id) target.searchParams.set('id',id);
location.replace(target.href);
