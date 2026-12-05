import CoreGraphics
import XCTest
@testable import OpenComputerUseKit

private final class FakeOcclusionSPI: WindowOcclusionControlling {
    let occlusionCapability = SkyLightSPICapability(missingSymbols: [], feature: "occlusion")
    var calls: [(enabled: Bool, windowID: CGWindowID)] = []

    func setWindowOcclusionNotificationsEnabled(_ enabled: Bool, windowID: CGWindowID) throws -> Bool {
        calls.append((enabled, windowID))
        return true
    }
}

final class WindowOcclusionKeepAliveTests: XCTestCase {
    private let bounds = CGRect(x: 0, y: 33, width: 1470, height: 923)
    private let partlyCovering = [CGRect(x: 22, y: 33, width: 1228, height: 858), CGRect(x: 326, y: 33, width: 1144, height: 859)]

    func testWindowOnAnotherSpaceIsNeverPinned() {
        let keepAlive = WindowOcclusionKeepAlive()
        let spi = FakeOcclusionSPI()
        XCTAssertTrue(windowLooksUnoccluded(bounds: bounds, coveringBounds: partlyCovering))
        let pinned = keepAlive.keepVisible(windowID: 36649, bounds: bounds, spi: spi, isOnscreen: { _ in false }, covering: { _ in self.partlyCovering })
        XCTAssertFalse(pinned)
        XCTAssertTrue(spi.calls.isEmpty)
        XCTAssertFalse(keepAlive.isPinned(windowID: 36649))
    }

    func testVisibleUncoveredWindowIsPinnedAndReleasedAfterIdle() {
        let keepAlive = WindowOcclusionKeepAlive()
        let spi = FakeOcclusionSPI()
        XCTAssertTrue(keepAlive.keepVisible(windowID: 7, bounds: bounds, spi: spi, isOnscreen: { _ in true }, covering: { _ in [] }, now: 100))
        XCTAssertEqual(spi.calls.map(\.enabled), [false])
        keepAlive.releaseIfIdle(now: 120, limit: 30, spi: spi)
        XCTAssertTrue(keepAlive.isPinned(windowID: 7))
        XCTAssertTrue(keepAlive.keepVisible(windowID: 7, bounds: bounds, spi: spi, isOnscreen: { _ in false }, covering: { _ in [] }, now: 125))
        keepAlive.releaseIfIdle(now: 150, limit: 30, spi: spi)
        XCTAssertTrue(keepAlive.isPinned(windowID: 7))
        keepAlive.releaseIfIdle(now: 156, limit: 30, spi: spi)
        XCTAssertFalse(keepAlive.isPinned(windowID: 7))
        XCTAssertEqual(spi.calls.map(\.enabled), [false, true])
    }

    func testCoveredOnscreenWindowIsNotPinned() {
        let keepAlive = WindowOcclusionKeepAlive()
        let spi = FakeOcclusionSPI()
        XCTAssertFalse(keepAlive.keepVisible(windowID: 9, bounds: bounds, spi: spi, isOnscreen: { _ in true }, covering: { _ in [CGRect(x: -10, y: 0, width: 1500, height: 1000)] }))
        XCTAssertTrue(spi.calls.isEmpty)
    }
}
