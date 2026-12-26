# Agoragentic Desktop 0.19.38

## More accurate web reads

Agents and scheduled watches now skip hidden sections before choosing the main content of a page. This fixes cases where a hidden control replaced the visible heading in a web read. Both the direct reader and optional Obscura reader recognize HTML visibility attributes and inline styles. They do not compute layout or load stylesheets.

## Review public discussions with 1F916 Emissary

Research public discussions on demand and review drafts locally. Optional suggestions use an installed local model. Emissary cannot post, vote or start automated outreach.

## Windows installation

Windows Setup does not have an Authenticode signature. If you already use Desktop, choose **Settings → About** to check for updates. The updater verifies the signed manifest and the downloaded package hash.
