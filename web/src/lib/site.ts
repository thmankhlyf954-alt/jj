// The public site: links that open outside the app (a customer's debt page, the alerts page).
// The Android app runs from its own local origin, so its links must name the site itself.
import { withBasePath } from "./base-path.ts";

const PUBLISHED = "https://thmankhlyf954-alt.github.io/jj";

export function siteUrl(path: string, native: boolean, origin: string, basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "", published = process.env.NEXT_PUBLIC_SITE_URL || PUBLISHED): string {
  return native ? `${published.replace(/\/+$/, "")}${path}` : `${origin}${withBasePath(path, basePath)}`;
}
