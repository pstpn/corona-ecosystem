import ImageIO
import SwiftUI
import UIKit

private let downloadPrefix = "Corona-Preview-"

// Share and the viewer own their local copies only while their sheets are open.
func prepareDownload(_ source: URL, name: String) throws -> URL {
  let safe = URL(fileURLWithPath: name).lastPathComponent
  guard !["", ".", "..", "/"].contains(safe) else { throw AppIssue("Check the file name.") }
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(
    downloadPrefix + UUID().uuidString, isDirectory: true)
  let target = folder.appendingPathComponent(safe)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
  do {
    try FileManager.default.moveItem(at: source, to: target)
    try FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
    return target
  } catch {
    removeDownload(target)
    throw error
  }
}

func removeDownload(_ file: URL) {
  let folder = file.deletingLastPathComponent()
  guard file.isFileURL, folder.lastPathComponent.hasPrefix(downloadPrefix),
    UUID(uuidString: String(folder.lastPathComponent.dropFirst(downloadPrefix.count))) != nil,
    folder.deletingLastPathComponent().standardizedFileURL.path
      == FileManager.default.temporaryDirectory.standardizedFileURL.path
  else { return }
  try? FileManager.default.removeItem(at: folder)
}

// A chat and Drive often show the same photo. Share one request, downsample
// off the UI thread, and discard this space's cache when membership changes.
@MainActor final class PhotoThumbnails {
  private let images = NSCache<NSString, UIImage>()
  private var pending = [String: Task<UIImage?, Never>]()
  private var generation = 0

  init() { images.totalCostLimit = 24 * 1024 * 1024 }

  func clear() {
    generation += 1
    images.removeAllObjects()
    for task in pending.values { task.cancel() }
    pending.removeAll()
  }

  func load(_ id: Int, in base: String, from service: Service) async -> UIImage? {
    let path = base + "/files/\(id)?preview=1"
    if let image = images.object(forKey: path as NSString) { return image }
    if let task = pending[path] { return await task.value }
    let epoch = generation
    let task = Task.detached(priority: .userInitiated) { () -> UIImage? in
      guard let data = try? await service.raw(path), !Task.isCancelled,
        let source = CGImageSourceCreateWithData(data as CFData, nil)
      else { return nil }
      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 1024,
        kCGImageSourceShouldCacheImmediately: true,
      ]
      guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
        !Task.isCancelled
      else { return nil }
      return UIImage(cgImage: thumbnail)
    }
    pending[path] = task
    let image = await task.value
    guard generation == epoch else { return nil }
    pending[path] = nil
    if let image, let cg = image.cgImage {
      images.setObject(image, forKey: path as NSString, cost: cg.bytesPerRow * cg.height)
    }
    return image
  }
}

struct OpenPhoto: Identifiable {
  let url: URL
  var id: URL { url }
}

struct PhotoViewer: View {
  let photo: OpenPhoto
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduced
  @State private var image: UIImage?
  @State private var failed = false
  @State private var sharing = false
  @State private var zoomed = false
  @GestureState private var drag: CGFloat = 0

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Button {
          dismiss()
        } label: {
          Image(systemName: "xmark").frame(width: 48, height: 48)
        }
        .accessibilityLabel(localCopy("Close")).accessibilityIdentifier("closePhoto")
        Text(photo.url.lastPathComponent).font(.headline).lineLimit(1).truncationMode(.middle)
          .frame(maxWidth: .infinity)
        Button {
          sharing = true
        } label: {
          Image(systemName: "square.and.arrow.up").frame(width: 48, height: 48)
        }
        .accessibilityLabel(localCopy("Share")).accessibilityIdentifier("sharePhoto")
      }.buttonStyle(TouchFeedback()).padding(.horizontal, 8)
      ZStack {
        if let image {
          ZoomPhoto(image: image, name: photo.url.lastPathComponent, zoomed: $zoomed)
            .transition(.opacity)
        } else if failed {
          ContentUnavailableView(localCopy("Could not display this photo."), systemImage: "photo")
        } else {
          ProgressView().tint(.white)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .offset(y: reduced ? 0 : drag)
      .simultaneousGesture(
        DragGesture(minimumDistance: 14)
          .updating($drag) { value, offset, _ in
            if !zoomed && value.translation.height > abs(value.translation.width) {
              offset = value.translation.height
            }
          }
          .onEnded { value in
            if !zoomed && value.translation.height > 64 && value.predictedEndTranslation.height > 155
              && value.translation.height > abs(value.translation.width)
            {
              dismiss()
            }
          }
      )
    }
    .foregroundStyle(.white).background(Color.black.ignoresSafeArea())
    .sheet(isPresented: $sharing) { Share(url: photo.url, cleanup: false) }
    .task(id: photo.id) {
      let url = photo.url
      let picture = await Task.detached(priority: .userInitiated) { () -> UIImage? in
        // Constrain the decoded image size even if the original has enormous dimensions.
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let options: [CFString: Any] = [
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceCreateThumbnailWithTransform: true,
          kCGImageSourceThumbnailMaxPixelSize: 4096,
          kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: bitmap)
      }.value
      guard !Task.isCancelled else { return }
      failed = picture == nil
      withAnimation(reduced ? nil : .easeOut(duration: 0.13)) { image = picture }
    }
  }
}

private struct ZoomPhoto: UIViewRepresentable {
  let image: UIImage
  let name: String
  @Binding var zoomed: Bool
  func makeUIView(context: Context) -> PhotoScroll {
    let scroll = PhotoScroll(frame: .zero)
    scroll.picture.image = image
    scroll.picture.isAccessibilityElement = true
    scroll.picture.accessibilityLabel = name
    scroll.picture.accessibilityIdentifier = "openedPhoto"
    scroll.picture.accessibilityTraits = .image
    scroll.scaleChanged = { zoomed = $0 }
    return scroll
  }
  func updateUIView(_ scroll: PhotoScroll, context: Context) {}
}

// UIScrollView handles inertial movement and simultaneous pinch and pan on
// the display's own refresh cycle. SwiftUI only needs to know if a drag can dismiss.
private final class PhotoScroll: UIScrollView, UIScrollViewDelegate {
  let picture = UIImageView()
  var scaleChanged: ((Bool) -> Void)?
  private var previousSize = CGSize.zero
  private var enlarged = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    delegate = self
    showsVerticalScrollIndicator = false
    showsHorizontalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
    maximumZoomScale = 6
    addSubview(picture)
    let tap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom(_:)))
    tap.numberOfTapsRequired = 2
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.size != previousSize, bounds.width > 0, bounds.height > 0,
      let size = picture.image?.size, size.width > 0, size.height > 0
    else { return }
    previousSize = bounds.size
    zoomScale = 1
    let fit = min(bounds.width / size.width, bounds.height / size.height)
    picture.frame = CGRect(x: 0, y: 0, width: size.width * fit, height: size.height * fit)
    contentSize = picture.frame.size
    centerPicture()
  }

  private func centerPicture() {
    let horizontal = max(0, (bounds.width - contentSize.width) * 0.5)
    let vertical = max(0, (bounds.height - contentSize.height) * 0.5)
    contentInset = UIEdgeInsets(top: vertical, left: horizontal, bottom: vertical, right: horizontal)
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    centerPicture()
    let large = zoomScale > 1.01
    if large != enlarged {
      enlarged = large
      scaleChanged?(large)
    }
  }

  @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
    let animated = !UIAccessibility.isReduceMotionEnabled
    if enlarged {
      setZoomScale(1, animated: animated)
      return
    }
    let point = tap.location(in: picture)
    let w = bounds.width / 2.5
    let h = bounds.height / 2.5
    zoom(to: CGRect(x: point.x - w / 2, y: point.y - h / 2, width: w, height: h), animated: animated)
  }
}
