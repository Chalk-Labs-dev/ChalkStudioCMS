import {
  createChalkStudioApp,
  getAuthorInitials,
  enrichPostsForRender,
  findAuthor,
  getSiteMeta,
  readerHeaders,
  getSortedLivePosts,
} from './app';

export * from './config';
export * from './storage';
export * from './cache';
export * from './middleware/auth';
export {
  createLiquidEngine,
  markdownToHtml,
  estimateReadingTime,
  extractInitials,
  resolveTemplatePath,
  templateRegistry,
  defaultTemplateResolver,
  lookupTemplate,
  virtualFS,
  liquidEngine,
  renderTemplate,
  MemoryTemplateResolver,
  FsTemplateResolver,
  type TemplateResolver,
  type FsTemplateResolverOptions,
} from './templating';

export {
  createChalkStudioApp,
  getAuthorInitials,
  enrichPostsForRender,
  findAuthor,
  getSiteMeta,
  readerHeaders,
  getSortedLivePosts,
};

const app = createChalkStudioApp();

export default app;
