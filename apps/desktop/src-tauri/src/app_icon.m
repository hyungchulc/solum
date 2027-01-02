#import <AppKit/AppKit.h>

// The icon that macOS has for an app, as a PNG of 64 by 64 pixels in base64, or NULL when this Mac has no such app.
// Any thread may ask. The caller frees what it gets.
char *solum_app_icon(const char *bundle_id) {
    @autoreleasepool {
        NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
        NSURL *app = [workspace URLForApplicationWithBundleIdentifier:@(bundle_id)];
        NSImage *icon = app ? [workspace iconForFile:app.path] : nil;
        NSBitmapImageRep *pixels = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:64 pixelsHigh:64 bitsPerSample:8
                                                                      samplesPerPixel:4 hasAlpha:YES isPlanar:NO
                                                                       colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        NSGraphicsContext *context = icon && pixels ? [NSGraphicsContext graphicsContextWithBitmapImageRep:pixels] : nil;
        if (!context) return NULL;
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext.currentContext = context;
        [icon drawInRect:NSMakeRect(0, 0, 64, 64)];
        [NSGraphicsContext restoreGraphicsState];
        NSString *png = [[pixels representationUsingType:NSBitmapImageFileTypePNG properties:@{}] base64EncodedStringWithOptions:0];
        return png ? strdup(png.UTF8String) : NULL;
    }
}
