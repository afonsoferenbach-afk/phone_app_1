// Runs before the page is drawn, so that a dark screen doesn't flash white.
(function () {
  var saved = {};
  try {
    saved = JSON.parse(localStorage.getItem('parley-preferences')) || {};
  } catch (error) {
    // Nothing saved, or no storage in this window.
  }
  var theme = saved.theme || 'system';
  var dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  var root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.text = saved.textSize || 'normal';
  root.dataset.wallpaper = saved.wallpaper === false ? 'off' : 'on';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#161717' : '#ffffff';
})();
