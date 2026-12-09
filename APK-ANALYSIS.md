# MovieeBox-02-12-26-MD.apk — static analysis report

## Scope and method
Inspected the supplied APK archive, its three DEX files, selected assets, embedded JSON, and signing certificate. This is static inspection only: the APK was not installed or executed, and no live API requests were sent. The APK contains:
- `classes.dex` (~68.3 MB)
- `classes2.dex` (~16 KB)
- `classes3.dex` (~148.6 KB)

The key MovieBox-related strings are concentrated in `classes3.dex`, not the primary `classes.dex`.

## Findings directly supported by the APK

### 1. App/backend references
Embedded API host strings include:
- `api3.aoneroom.com`
- `api4.aoneroom.com`
- `api4sg.aoneroom.com`
- `api5.aoneroom.com`
- `api6.aoneroom.com`

The APK contains route strings:
- `/wefeed-mobile-bff/subject-api/play-info/v2`
- `/wefeed-mobile-bff/user-api/visitor-login`
- `/wefeed-tv-bff/subject/play-info/v2`
- `/wefeed-mobile-bff/subject-api/resource-position`
- `/wefeed-mobile-bff/subject-api/resource-position/v2`
- `/wefeed-mobile-bff/subject-api/resource/v2`
- `/wefeed-mobile-bff/subject-api/bottom-tab`
- `/wefeed-mobile-bff/activity/marketing/sku-promotion`
- `/wefeed-mobile-bff/tab-operating-page`
- `/wefeed-mobile-bff/user-api/profile`
- `/wefeed-mobile-bff/vip/member/detail`

The APK also contains header/token-related strings:
- `x-client-info`
- `x-client-token`
- `x-tr-signature`
- `visitorToken`
- `clientToken`

The route strings establish that these paths are referenced by the APK. They do **not** establish a valid request body, required headers, signature algorithm/key, response schema, or that an external bot is authorized to call them.

### 2. Playback-related code markers
`classes3.dex` includes class/method markers for:
- `hx/gateway/*`
- `hx/dash/*`
- `hx/rewrite/*`
- `hx/loopback/*`

Examples include `GatewaySignature`, `GatewayHeaders`, `CloudFrontPlayInfoClient`, `PlayInfoAcceptance`, `DashManifest`, `DashManifestParser`, `DashInterceptor`, `DashServer`, `PlayInfoRewriter`, `MemberInfoRewriter`, and `ResourceListRewriter`.

It also contains strings such as:
- `MovieBoxDashInterceptor`
- `TV playback uses signed DASH streams`
- `no signed DASH resource`
- `signed DASH resource moved to`
- `http://127.0.0.1:47291/dash/`
- `gateway_secret_online`
- `hx_host_config`
- `hx_unlock_premium`
- `Laboratory unlocked`

These are strong indicators that this APK includes additional gateway, playback, local-loopback, and response-rewriting components. They are not sufficient to reconstruct or safely reproduce those components.

### 3. Config/assets
The APK includes assets named:
- `hx_host_config`
- `hx_unlock_premium`
- `hx.factory`
- `hx.hook`
- `hx.classes`
- `hx.cer`
- `watch_info.js`
- `appTab.json`

`appTab.json` contains UI tabs including Home, Trending, Movie, TV, TV Channel, Anime, ShortTV, Kids, Education, Music, and Game. This supports the presence of a Trending UI tab but does not reveal the live catalogue API request.

### 4. Signing certificate / provenance warning
The embedded `META-INF/BNDLTOOL.RSA` certificate is self-signed. Its subject and issuer identify:
`C=IN, ST=Protection, L=Modder, O=Devloper, OU=Android, CN=Gold Mods`

This is not evidence of an official MovieBox publisher signature. The APK should be treated as a modified/unverified build, not a trusted official SDK or API specification. Do not enter personal credentials or payment information into an app of uncertain provenance.

## What could not be established
Static strings alone do not reveal:
- the complete catalogue/trending/search endpoint and request parameters;
- the exact visitor-login payload and token lifecycle;
- the signature-generation algorithm and any private/online signing secret;
- valid play-info response structures or authorized playback URLs;
- whether the API accepts third-party clients;
- the cause of a previous HTTP 407 response.

No successful live API call was made. In particular, HTTP 407 normally indicates proxy authentication is required; it is not proof that a guessed MovieBox endpoint is correct.

## Conclusion
The APK provides useful route and component names, but it does not provide a verified, safe, standalone MovieBox API integration for a Telegram bot. The supplied ZIP therefore does not pretend to call MovieBox's private playback system or bypass signed DASH/DRM/access controls.

The included Telegram bot is independently functional as a catalogue and video-delivery bot: an owner can add movie metadata and upload an authorized video; users can browse/search, select a personal quality preference, and receive the stored Telegram video. The selected quality is recorded as a preference, but this release does not transcode the uploaded video. The actual file quality remains the quality of the owner's uploaded source.
