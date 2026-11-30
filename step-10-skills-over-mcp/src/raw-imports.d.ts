// Lets the Worker import a built widget page as text (Vite's ?raw), Step 09.
declare module "*.html?raw" {
  const html: string;
  export default html;
}

// Step 10: the skill files (skills/<name>/*.md), bundled into the Worker.
declare module "*.md?raw" {
  const text: string;
  export default text;
}
