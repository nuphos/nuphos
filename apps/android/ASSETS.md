# Connector image sources

Every bundled mark was copied byte-for-byte from the existing iOS asset catalog
in this repository. Only filenames were changed for the Android light/dark asset
lookup. No external downloads or SVG transformations were used. Existing brand
ownership and licensing remain unchanged.

The AWS marks no longer match their iOS sources byte-for-byte. #4780 removed the
`width="800px" height="800px"` attributes from the root `<svg>` element of both iOS
files, and the Android copies still carry them. The `viewBox` and paths are the same.

Exact source files (relative to `apps/ios/nuphos-ios/Assets.xcassets/Logos/`):

- `logo-aliyun-light.svg`: `logo-aliyun.imageset/aliyun.svg`
- `logo-asana-light.svg`: `logo-asana.imageset/asana.svg`
- `logo-aws-dark.svg`: `logo-aws.imageset/aws-dark.svg`
- `logo-aws-light.svg`: `logo-aws.imageset/aws.svg`
- `logo-azure-light.svg`: `logo-azure.imageset/azure.svg`
- `logo-betterstack-light.svg`: `logo-betterstack.imageset/betterstack.svg`
- `logo-cloudflare-light.svg`: `logo-cloudflare.imageset/cloudflare.svg`
- `logo-discord-light.svg`: `logo-discord.imageset/logo-discord.svg`
- `logo-figma-light.svg`: `logo-figma.imageset/figma.svg`
- `logo-supabase-light.svg`: `logo-supabase.imageset/supabase.svg`
- `logo-vercel-dark.svg`: `logo-vercel.imageset/vercel-dark.svg`
- `logo-vercel-light.svg`: `logo-vercel.imageset/vercel-light.svg`
- `logo-canva-dark.svg`: `logo-canva.imageset/canva-dark.svg`
- `logo-canva-light.svg`: `logo-canva.imageset/canva-light.svg`
- `logo-gcp-light.svg`: `logo-gcp.imageset/gcp.svg`
- `logo-github-dark.svg`: `logo-github.imageset/github-dark.svg`
- `logo-github-light.svg`: `logo-github.imageset/github-light.svg`
- `logo-gitlab-light.svg`: `logo-gitlab.imageset/gitlab.svg`
- `logo-gmail-light.svg`: `logo-gmail.imageset/logo-gmail.svg`
- `logo-google-calendar-light.svg`: `logo-google-calendar.imageset/logo-google-calendar.svg`
- `logo-google-drive-light.svg`: `logo-google-drive.imageset/logo-google-drive.svg`
- `logo-grafana-light.svg`: `logo-grafana.imageset/grafana.svg`
- `logo-hetzner-light.svg`: `logo-hetzner.imageset/hetzner.svg`
- `logo-huawei-light.svg`: `logo-huawei.imageset/huawei.svg`
- `logo-jira-light.svg`: `logo-jira.imageset/jira.svg`
- `logo-kubernetes-light.svg`: `logo-kubernetes.imageset/kubernetes.svg`
- `logo-linear-light.svg`: `logo-linear.imageset/linear.svg`
- `logo-linode-light.png`: `logo-linode.imageset/akamai.png`
- `logo-notion-dark.svg`: `logo-notion.imageset/notion-dark.svg`
- `logo-notion-light.svg`: `logo-notion.imageset/notion-light.svg`
- `logo-plaud-light.svg`: `logo-plaud.imageset/plaud.svg`
- `logo-posthog-light.svg`: `logo-posthog.imageset/posthog.svg`
- `logo-resend-light.svg`: `logo-resend.imageset/resend.svg`
- `logo-secureframe-light.png`: `logo-secureframe.imageset/secureframe.png`
- `logo-sentry-light.svg`: `logo-sentry.imageset/sentry.svg`
- `logo-slack-light.svg`: `logo-slack.imageset/logo-slack.svg`
- `logo-sonarqube-light.svg`: `logo-sonarqube.imageset/sonarqube.svg`
- `logo-tailscale-dark.svg`: `logo-tailscale.imageset/tailscale-dark.svg`
- `logo-tailscale-light.svg`: `logo-tailscale.imageset/tailscale-light.svg`
- `logo-tencent-light.svg`: `logo-tencent.imageset/tencent.svg`
- `logo-trello-light.svg`: `logo-trello.imageset/trello.svg`
- `logo-upstash-light.svg`: `logo-upstash.imageset/upstash.svg`
- `logo-uptime-kuma-light.svg`: `logo-uptime-kuma.imageset/uptime-kuma.svg`
- `logo-vanta-light.png`: `logo-vanta.imageset/vanta.png`
- `logo-volcengine-light.svg`: `logo-volcengine.imageset/volcengine.svg`
- `logo-zeabur-dark.svg`: `logo-zeabur.imageset/zeabur-dark-bg.svg`
- `logo-zeabur-light.svg`: `logo-zeabur.imageset/zeabur-light-bg.svg`

The Microsoft marks have no iOS asset. They were copied byte-for-byte from the desktop
app's `apps/desktop/public/`, which My connections uses on desktop. Outlook Calendar shows
the Outlook mark, as on desktop.

- `logo-microsoft-teams-light.svg`: `microsoft-teams.svg`
- `logo-onedrive-light.svg`: `onedrive.svg`
- `logo-outlook-light.svg`: `outlook.svg`

# Nuphos mark sources

`app/src/main/res/drawable/ic_notification.xml` (notification small icon) and
`app/src/main/res/drawable/app_icon_b2_monochrome.xml` (themed-icon layer of the default
app icon B2) share one traced path, not the brand master vector. The single-color mark on
[nuphos.ai/brand](https://nuphos.ai/brand), `nuphos-icon-mono-white.svg`, wraps a
1254 × 1254 PNG. The PNG's alpha channel was thresholded at 128 and traced with Potrace
1.16 (`--turdsize 20 --alphamax 1.0 --opttolerance 0.4`). Both drawables keep Potrace's
coordinates and place them with a group transform:

- `ic_notification.xml`: the PNG's full canvas spans the 24 dp viewport. The mark itself
  covers about 19.3 dp, leaving about 2.4 dp on each side.
- `app_icon_b2_monochrome.xml`: the PNG's canvas spans the middle 72 dp of the 108 dp
  adaptive layer, so the mark (about 58 dp) sits inside the 66 dp safe zone.

Replace both with the master path if one becomes available.
`apps/desktop/scripts/render-app-icons.mjs` references the B2 monochrome layer but does
not generate it.
