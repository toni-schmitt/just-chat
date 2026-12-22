#import <AppKit/AppKit.h>
#import "DockArt.h"

// Loaded by macOS for a pinned, non-running app. No Electron, timer, or
// access to the profile. A notification only prompts a fresh preference read.
@interface JCSceneDockTile : NSObject <NSDockTilePlugIn>
@property(nonatomic, strong) NSDockTile *tile;
@end

@implementation JCSceneDockTile
- (void)dealloc {
    [NSDistributedNotificationCenter.defaultCenter removeObserver:self];
}

- (void)setDockTile:(NSDockTile *)tile {
    NSDistributedNotificationCenter *center = NSDistributedNotificationCenter.defaultCenter;
    [center removeObserver:self];
    self.tile = tile;
    if (!tile) return;
    [center addObserver:self selector:@selector(refresh:) name:DockChanged object:nil
        suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
    [self refresh:nil];
}

- (void)refresh:(NSNotification *)notification {
    NSDockTile *tile = self.tile;
    if (!tile) return;
    CFPreferencesAppSynchronize(DockDomain);
    NSData *pixels = CFBridgingRelease(CFPreferencesCopyAppValue(DockKey, DockDomain));
    CGImageRef image = CreateTileImage(pixels, TilePixels);
    if (!image) {
        tile.contentView = nil;
    } else {
        NSImageView *view = [[NSImageView alloc] initWithFrame:(NSRect){NSZeroPoint, tile.size}];
        view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        view.imageScaling = NSImageScaleProportionallyUpOrDown;
        view.image = [[NSImage alloc] initWithCGImage:image size:tile.size];
        CGImageRelease(image);
        tile.contentView = view;
    }
    [tile display];
}
@end
