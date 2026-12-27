/// <reference types="vite/client" />
declare module '*.gz?inline&url' {
  const url: string;
  export default url;
}
