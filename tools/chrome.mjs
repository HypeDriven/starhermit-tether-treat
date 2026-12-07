// Chrome for the browser checks. On a machine without a GPU the studio launcher's software flags
// (ANGLE on Vulkan) leave the WebGPU canvas blank, so software runs use ANGLE on SwiftShader.
export async function launch(chromium) {
  const adapter = process.env.GPU_ADAPTER || 'AMD';
  if (adapter !== 'software') {
    const { launchChrome } = await import('/home/albert/games/tools/gpu-chrome.mjs');
    return launchChrome(chromium);
  }
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', timeout: 120000,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
      '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required',
      ...JSON.parse(process.env.CHROME_EXTRA_ARGS || '[]')],
  });
  return { browser, gpu: 'software', close: () => browser.close() };
}
