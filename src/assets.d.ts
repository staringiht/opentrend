/** 打赏二维码等静态图由 esbuild 以 data URL 打进 main.js。 */
declare module '*.png' {
  const src: string;
  export default src;
}
