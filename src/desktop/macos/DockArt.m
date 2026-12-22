#import "DockArt.h"

// Use the same 1024-unit drawing for the packaged app and the running Dock tile.
// The scene is already cropped with its horizon at the top ripple.
static void tilePath(CGContextRef c, CGFloat inset) {
    const CGFloat edge = 100 + inset, side = 1024 - 2 * edge;
    CGContextBeginPath(c);
    CGContextSaveGState(c);
    CGContextTranslateCTM(c, edge, edge);
    CGContextMoveToPoint(c, 0, 270);
    for (int corner = 0; corner < 4; ++corner) {
        CGContextAddCurveToPoint(c, 0, 77, 77, 0, 270, 0);
        CGContextAddLineToPoint(c, side - 270, 0);
        CGContextTranslateCTM(c, side, 0);
        CGContextRotateCTM(c, M_PI_2);
    }
    CGContextClosePath(c);
    CGContextRestoreGState(c);
}

NSData *DrawTile(CGImageRef scene, size_t size, double phase) {
    if (!scene || !size) return nil;
    NSMutableData *pixels = [NSMutableData dataWithLength:size * size * 4];
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!rgb) return nil;
    CGContextRef c = CGBitmapContextCreate(pixels.mutableBytes, size, size, 8, size * 4,
                                         rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    if (!c) {
        CGColorSpaceRelease(rgb);
        return nil;
    }
    CGFloat scale = size / 1024.0;
    CGContextScaleCTM(c, scale, scale);
    CGContextSaveGState(c);
    tilePath(c, 0);
    CGContextClip(c);
    CGContextSetInterpolationQuality(c, kCGInterpolationHigh);
    CGContextDrawImage(c, CGRectMake(100, 100, 824, 824), scene);

    // Work in the header mark's 32-unit coordinate system, y down.
    CGContextTranslateCTM(c, 192, 836);
    CGContextScaleCTM(c, 20, -20);
    CGContextSetRGBFillColor(c, 237./255, 143./255, 102./255, 1);
    CGContextFillEllipseInRect(c, CGRectMake(8.5, 4.5, 15, 15));
    CGColorRef shadow = CGColorCreate(rgb, (CGFloat[]){.08, .12, .22, .35});
    CGContextSetShadowWithColor(c, CGSizeMake(0, -4 * scale), 18 * scale, shadow);
    CGColorRelease(shadow);
    CGContextSetRGBStrokeColor(c, 1, 248./255, 236./255, 1);
    CGContextSetLineWidth(c, 2);
    CGContextSetLineCap(c, kCGLineCapRound);
    const CGFloat start[] = {2, 2, 6, 11}, arch[] = {3, 3, 2, 0};
    for (int i = 0; i < 4; ++i) {
        double p = phase * 2 * M_PI - i * 1.1;
        CGFloat dx = .35 * cos(p), dy = .55 * sin(p), y = 15 + i * 4;
        CGContextMoveToPoint(c, start[i] + dx, y + dy * .4);
        CGContextAddQuadCurveToPoint(c, 16 + dx * 3, y - arch[i] - dy * 1.3,
                                    32 - start[i] + dx, y + dy * .4);
    }
    CGContextStrokePath(c);
    CGContextRestoreGState(c);

    tilePath(c, 1.5);
    CGContextSetLineWidth(c, 3);
    CGContextReplacePathWithStrokedPath(c);
    CGContextClip(c);
    CGFloat highlights[] = {1,1,1,.45, 1,1,1,.08, 1,1,1,.22};
    CGGradientRef rim = CGGradientCreateWithColorComponents(rgb, highlights, NULL, 3);
    CGContextDrawLinearGradient(c, rim, CGPointMake(0, 924), CGPointMake(0, 100), 0);
    CGGradientRelease(rim);
    CGContextRelease(c);
    CGColorSpaceRelease(rgb);
    return pixels;
}
