/**
 * Template Resolver Contract
 * Abstraction layer for resolving and loading Liquid templates across runtimes (Node, Bun, Cloudflare Workers).
 */
export interface TemplateResolver {
  /**
   * Resolves a template string by its relative path or include name:
   * e.g. '_layouts/home.liquid', 'hero-card', '_includes/nav.liquid', 'feed.xml.liquid'
   */
  getTemplate(path: string): Promise<string | undefined> | string | undefined;

  /**
   * Checks if a template exists
   */
  hasTemplate(path: string): Promise<boolean> | boolean;

  /**
   * Lists all available template paths
   */
  listTemplates(): Promise<string[]> | string[];
}
