// The light or dark theme, as on separe.dev: light unless the visitor picks dark with the header's switch
// (components/HeaderNav.tsx). There is no system preference. The choice is kept in localStorage and put on <html> by
// an inline script in <head> (app/[site]/[lang]/layout.tsx), before <body> is parsed, so a dark page never flashes
// white. A plain module, not the client component, so the root layout gets the script as a string.

export const THEME_KEY = 'separe-demo-theme'

/** Runs inline in <head>: html.dark before the first paint when the visitor chose dark. */
export const THEME_BOOT = `(function(){try{if(localStorage.getItem('${THEME_KEY}')==='dark')document.documentElement.classList.add('dark')}catch(e){}})()`
