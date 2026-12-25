/** Read by the plugin in vite.config.ts. */
declare module "*.toml" {
  const content: unknown;
  export default content;
}
