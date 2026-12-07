# Releasing Parquet Viewer

## Build the VSIX

Use Node.js 22 or later. The initial release uses version `0.0.1`.

```sh
npm ci
npm run package
```

The package command runs the tests and writes `parquet-viewer.vsix`. The GitHub workflow runs the same build and provides the VSIX as a downloadable artifact.

## Draft a GitHub release

After pushing the release source to `main`, run this command from the checkout with GitHub CLI signed in:

```sh
gh release create v0.0.1 parquet-viewer.vsix --target main --draft \
  --title "Parquet Viewer 0.0.1" --notes-file CHANGELOG.md
```

Open the draft on GitHub and publish it when ready. Keep the asset name `parquet-viewer.vsix` so the download link in the README keeps working.

For a VS Code Marketplace release, upload the same VSIX from the `XueruWen` publisher's management page.
