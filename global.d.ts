declare module '*.css' {
  const content: string;
  export default content;
}

declare module '*.css?raw' {
  const content: string;
  export default content;
}

declare module '*.svg' {
  const content: string;
  export default content;
}

declare module '*.jpg' {
  const content: string;
  export default content;
}

declare module 'markdown-it-task-lists';

interface ElectronRuntimeConfig {
  isElectron?: boolean;
  port: number;
  backendUrl: string;
  getBootstrapSecret?: () => Promise<string>;
}

interface Window {
  electronConfig?: ElectronRuntimeConfig;
}
