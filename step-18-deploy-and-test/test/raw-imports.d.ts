// Lets a test import a policy file as text (Vite's ?raw), so the splitter is
// tested on the real file and its real line numbers.
declare module "*.md?raw" {
  const text: string;
  export default text;
}
