/** Where the browser keeps the choice of light or dark. `index.html` reads it before the app runs. */
export const THEME_KEY = 'command-inbox-theme-v2';

/** What a press on the button for the colours does. */
export const themeWords = (dark: boolean) => (dark ? 'Switch to light mode' : 'Switch to dark mode');
