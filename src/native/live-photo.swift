import AVFoundation
import Foundation
import ImageIO
import UniformTypeIdentifiers

private let stillImageKey = "com.apple.quicktime.still-image-time"

private struct LivePhotoError: LocalizedError {
    let message: String

    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

private func writeCover(from asset: AVAsset, at time: CMTime, to url: URL, identifier: String) throws {
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero
    var actualTime = CMTime.invalid
    let image = try generator.copyCGImage(at: time, actualTime: &actualTime)
    guard actualTime == time else { throw LivePhotoError("无法读取所选的封面帧") }
    guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
        throw LivePhotoError("无法创建实况照片封面")
    }
    let properties: [CFString: Any] = [
        kCGImagePropertyMakerAppleDictionary: ["17": identifier],
        kCGImageDestinationLossyCompressionQuality: 0.95,
    ]
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw LivePhotoError("无法写入实况照片封面") }
}

private func writeMovie(from asset: AVAsset, at time: CMTime, frameDuration: CMTime, to url: URL, identifier: String) throws {
    guard let videoTrack = asset.tracks(withMediaType: .video).first else { throw LivePhotoError("片段内没有视频轨道") }
    let reader = try AVAssetReader(asset: asset)
    let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
    defer {
        if reader.status == .reading { reader.cancelReading() }
        if writer.status == .writing { writer.cancelWriting() }
    }

    let content = AVMutableMetadataItem()
    content.identifier = .quickTimeMetadataContentIdentifier
    content.dataType = kCMMetadataBaseDataType_UTF8 as String
    content.value = identifier as NSString
    writer.metadata = [content]

    var tracks = [videoTrack]
    if let audio = asset.tracks(withMediaType: .audio).first { tracks.append(audio) }
    var streams = try tracks.map { track -> (input: AVAssetWriterInput, output: AVAssetReaderTrackOutput) in
        let formats = track.formatDescriptions as! [CMFormatDescription]
        guard let format = formats.first else { throw LivePhotoError("无法读取轨道格式") }
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        output.alwaysCopiesSampleData = false
        let input = AVAssetWriterInput(mediaType: track.mediaType, outputSettings: nil, sourceFormatHint: format)
        if track.mediaType == .video { input.transform = track.preferredTransform }
        guard reader.canAdd(output), writer.canAdd(input) else { throw LivePhotoError("无法复制片段轨道") }
        reader.add(output)
        writer.add(input)
        return (input, output)
    }

    let stillFrame = AVMutableMetadataItem()
    stillFrame.keySpace = .quickTimeMetadata
    stillFrame.key = stillImageKey as NSString
    stillFrame.dataType = kCMMetadataBaseDataType_SInt8 as String
    stillFrame.value = NSNumber(value: Int8(-1))
    let marker = AVTimedMetadataGroup(items: [stillFrame], timeRange: CMTimeRange(start: time, duration: frameDuration))
    guard let format = marker.copyFormatDescription() else { throw LivePhotoError("无法创建封面定时元数据") }
    let metadata = AVAssetWriterInput(mediaType: .metadata, outputSettings: nil, sourceFormatHint: format)
    metadata.mediaTimeScale = frameDuration.timescale * 1000
    guard writer.canAdd(metadata) else { throw LivePhotoError("无法创建实况照片元数据轨道") }
    let adapter = AVAssetWriterInputMetadataAdaptor(assetWriterInput: metadata)
    writer.add(metadata)
    let association = AVAssetTrack.AssociationType.metadataReferent.rawValue
    if metadata.canAddTrackAssociation(withTrackOf: streams[0].input, type: association) {
        metadata.addTrackAssociation(withTrackOf: streams[0].input, type: association)
    }

    guard reader.startReading() else { throw reader.error ?? LivePhotoError("无法读取片段") }
    guard writer.startWriting() else { throw writer.error ?? LivePhotoError("无法创建实况照片视频") }
    writer.startSession(atSourceTime: .zero)
    guard adapter.append(marker) else { throw writer.error ?? LivePhotoError("无法写入封面时间") }
    metadata.markAsFinished()

    // Interleave the compressed samples so that both writer inputs can keep accepting data.
    var idleDeadline = DispatchTime.now() + .seconds(15)
    while !streams.isEmpty {
        guard writer.status == .writing else { throw writer.error ?? LivePhotoError("写入实况照片视频失败") }
        var advanced = false
        for index in streams.indices.reversed() {
            let (input, output) = streams[index]
            guard input.isReadyForMoreMediaData else { continue }
            if let sample = output.copyNextSampleBuffer() {
                guard input.append(sample) else { throw writer.error ?? LivePhotoError("无法写入视频或音频帧") }
            } else {
                if let error = reader.error { throw error }
                input.markAsFinished()
                streams.remove(at: index)
            }
            advanced = true
        }
        if advanced {
            idleDeadline = DispatchTime.now() + .seconds(15)
        } else {
            guard DispatchTime.now() < idleDeadline else { throw LivePhotoError("写入实况照片视频超时") }
            Thread.sleep(forTimeInterval: 0.002)
        }
    }

    writer.endSession(atSourceTime: videoTrack.timeRange.end)
    let finished = DispatchSemaphore(value: 0)
    writer.finishWriting { finished.signal() }
    guard finished.wait(timeout: .now() + .seconds(30)) == .success, writer.status == .completed else {
        throw writer.error ?? LivePhotoError("无法完成实况照片视频")
    }
}

@main
private enum LivePhoto {
    static func main() {
        do {
            let args = CommandLine.arguments
            guard args.count == 6, let frame = Int64(args[4]), frame >= 0,
                  let frameRate = Int32(args[5]), (1...120).contains(frameRate) else {
                throw LivePhotoError("用法：live-photo <片段.mov> <封面.jpg> <视频.mov> <封面帧> <帧率>")
            }
            let input = AVURLAsset(url: URL(fileURLWithPath: args[1]), options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
            let time = CMTime(value: frame, timescale: frameRate)
            let identifier = UUID().uuidString
            try writeCover(from: input, at: time, to: URL(fileURLWithPath: args[2]), identifier: identifier)
            try writeMovie(from: input, at: time, frameDuration: CMTime(value: 1, timescale: frameRate),
                           to: URL(fileURLWithPath: args[3]), identifier: identifier)
        } catch {
            fputs(error.localizedDescription + "\n", stderr)
            exit(EXIT_FAILURE)
        }
    }
}
