# Vision Board for NORTHSTAR 27

Open **Plan → Month → Vision Board**, or choose **Board** from the navigation. The active SAST date selects the month. Changing it also updates Plan. Opening /board directly can restore the most recently viewed month on this device. A sample session keeps its own disposable board.

1. Select **Add note** or **Add photo**. Choose a JPEG, PNG or WebP and describe what matters in it. Cancelling the picker adds nothing.
2. Tap a layer on the canvas or select it from **Layers**. The list runs from front to back. It reaches layers hidden behind others or partly outside the canvas. Drag the move handle, use arrow keys or choose **Position and tilt**. Shift and an arrow move by 10%. A plain arrow moves by 1%. Use the numeric fields for precise values. The resize controls keep the frame proportions.
3. Select **Crop** to adjust the photo inside the frame. Use **Upper left**, the direction buttons, the drag handle or the fields. Crop magnification ranges from 1× to 8×. The artboard has separate zoom controls from 50% to 200%. Above 100%, **Pan board** moves the view independently of the selected layer. **Fit** centres the whole board.
4. Use **Forward**, **Backward**, **Duplicate** or **Remove** from the tray. **Fill Board** previews a grid in the current layer order with tilt reset. Only **Apply layout** changes the board. Choose **Undo** in the confirmation to reverse the entire arrangement.
5. Choose **Full-screen preview**. Back or Escape returns to the selected layer. The Month thumbnail uses the same composition at Fit, without guides or handles.

## Local content and privacy

The file picker opens only when requested. The client accepts files up to 64 MiB and 96 million image pixels, confirms the file signature and decodes the oriented image. The browser renders upright pixels to a fresh canvas, drops source metadata and encodes WebP with a JPEG fallback. The longest edge is at most 1600 px and the file at most 16 MiB. It verifies the compressed image dimensions and computes SHA-256. It generates a thumbnail at most 320 px on either axis. Neither operation enlarges the source. A failed decode or failed transaction leaves the prior board intact.

The personal repository saves the placement, metadata, compressed bytes, thumbnail, receipt and undo information together. Linked workspaces also queue private transfer work through the authenticated server. A placement stores the media identifier and independent crop. Duplicating it reuses that asset. Removing it creates a deletion marker. Retaining the bytes protects references from other placements, pending operations, Undo and rollback. If an image is unavailable, the frame, description, crop and layer survive. Use **Retry photos** after reconnecting. A partial backup needs a complete replacement once media is recovered.

Month regenerates its preview from ordered live placements and their local thumbnails. Geometry uses fractions of one square side, with integer clockwise rotation around the centre. Crop coordinates refer to the upright source. The display clamps translation at the edges to maintain coverage. The layer order breaks ties by binary ID. The viewport is scoped to the owner, month and device. Pointer coordinates and uncommitted poses stay in memory. Preview, viewport and thumbnail state are disposable. Portable content consists of placements, media metadata and separately verified assets. The app uses short-lived object URLs for display and releases them on unmount.

## Verification

Run these commands with the project dependencies installed. The browser suite expects a production build and the project's supported Chromium.

```sh
node --import tsx --test unit/board-new-geometry.test.ts
npm run build
npm run e2e -- e2e/board-studio.spec.ts
```

The browser cases use a synthetic JPEG with orientation and a removable metadata marker. They exercise Year and Month history, layer and gesture behaviour, offline reload, crop and tilt at two sizes, one-step Fill Undo, the actual Month preview, backup and restore, decode and quota errors, missing bytes, text enlargement and both themes. The quota case injects a failure at the IndexedDB write. The picker and offline cases emulate cancellation and network loss. These checks do not certify a physical phone, installed PWA or hosted storage policies.
