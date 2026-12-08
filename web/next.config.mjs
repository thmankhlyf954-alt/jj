const isGHA = process.env.GITHUB_ACTIONS === "true";
const isCapacitorBuild = process.env.SAMA_BUILD_TARGET === "capacitor";
const repo = process.env.GITHUB_REPOSITORY ? process.env.GITHUB_REPOSITORY.split("/")[1] : "";
// SAMA_SITE_ROOT=1: built for the public site thmankhlyf954-alt.github.io (served at the root).
const isUserSite = repo.endsWith(".github.io") || process.env.SAMA_SITE_ROOT === "1";

// GitHub Pages needs a repository base path. Capacitor serves the exported
// application from its local WebView origin and must keep root-relative assets.
const basePath = isGHA && !isCapacitorBuild && repo && !isUserSite ? `/${repo}` : "";

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  env: {
    NEXT_PUBLIC_BASE_PATH: basePath,
    // Shown small under the shop name, so a screenshot tells which version is running.
    NEXT_PUBLIC_APP_COMMIT: process.env.NEXT_PUBLIC_APP_COMMIT || process.env.GITHUB_SHA || "",
  },
  ...(basePath ? { basePath, assetPrefix: basePath } : {}),
};

export default nextConfig;
