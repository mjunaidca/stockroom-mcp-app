// Lets the Worker import a built widget page as text (Vite's ?raw), Step 09.
declare module "*.html?raw" {
  const html: string;
  export default html;
}
