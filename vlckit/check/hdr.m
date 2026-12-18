// Plays each clip given with VLCKit in a UIKit view and reports what the screen was handed: the layer
// libVLC drew into and, for an AVSampleBufferDisplayLayer, the transfer function of the frame on
// screen (iOS 18's copyDisplayedPixelBuffer). HDR only reaches the screen as HDR when the frame keeps
// its PQ or HLG transfer; libVLC 3 draws into an OpenGL ES layer, which has no HDR output, and
// tone-maps to SDR before that. Clip names say what they must show: hdr10* and dv81* PQ, hlg* HLG,
// sdr* SDR. Anything else (dv5*: Dolby Vision profile 5 has no HDR10 base, and libVLC 4 hands it
// over untagged in a simulator, measured 2026-12-18) is reported, not checked. A clip given as
// name=url plays that url. With --seek it also seeks each clip to 80% once its clock runs and fails
// unless playback gets there; --trace, --log and --opt=:<media option> help find out why. Writes its report to Documents/hdr.txt and
// stdout, PASS or FAIL on the last line. Built and run by vlckit/check-hdr.sh.
#import <UIKit/UIKit.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#if __has_include(<VLCKit/VLCKit.h>)
#import <VLCKit/VLCKit.h>
#elif __has_include(<TVVLCKit/TVVLCKit.h>)
#import <TVVLCKit/TVVLCKit.h>
#else
#import <MobileVLCKit/MobileVLCKit.h>
#endif

@interface Check : UIResponder <UIApplicationDelegate>
@end

// iOS 27 refuses an app without scenes.
@interface Scene : UIResponder <UIWindowSceneDelegate>
@property (nonatomic) UIWindow *window;
@end

static NSMutableString *report;
static int failures;

static void say(NSString *format, ...) {
	va_list args;
	va_start(args, format);
	NSString *line = [[NSString alloc] initWithFormat:format arguments:args];
	va_end(args);
	printf("%s\n", line.UTF8String);
	fflush(stdout);
	[report appendFormat:@"%@\n", line];
}

static void spin(NSTimeInterval seconds) {
	[[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

static void layersOf(CALayer *layer, NSMutableArray<CALayer *> *into) {
	[into addObject:layer];
	for (CALayer *sub in layer.sublayers) layersOf(sub, into);
}

// How far above SDR white the screen shows right now: above 1 while HDR is on screen (iPhone, iPad).
static CGFloat headroomNow(void) {
#if TARGET_OS_TV
	return 0;
#else
	return UIScreen.mainScreen.currentEDRHeadroom;
#endif
}

static CGFloat headroomPotential(void) {
#if TARGET_OS_TV
	return 0;
#else
	return UIScreen.mainScreen.potentialEDRHeadroom;
#endif
}

static NSString *expectedTransfer(NSString *name) {
	if ([name hasPrefix:@"hdr10"] || [name hasPrefix:@"dv81"])
		return (__bridge NSString *)kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ;
	if ([name hasPrefix:@"hlg"]) return (__bridge NSString *)kCVImageBufferTransferFunction_ITU_R_2100_HLG;
	if ([name hasPrefix:@"sdr"]) return @"SDR";
	return nil;
}

static BOOL isHDRTransfer(NSString *transfer) {
	return [transfer isEqual:(__bridge NSString *)kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ] ||
		[transfer isEqual:(__bridge NSString *)kCVImageBufferTransferFunction_ITU_R_2100_HLG];
}

@implementation Check

- (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(NSDictionary *)options {
	return YES;
}

- (UISceneConfiguration *)application:(UIApplication *)app configurationForConnectingSceneSession:(UISceneSession *)session
	options:(UISceneConnectionOptions *)options {
	UISceneConfiguration *config = [[UISceneConfiguration alloc] initWithName:nil sessionRole:session.role];
	config.delegateClass = [Scene class];
	return config;
}

@end

@implementation Scene

- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
	self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
	self.window.rootViewController = [UIViewController new];
	self.window.rootViewController.view.backgroundColor = UIColor.blackColor;
	[self.window makeKeyAndVisible];
	// From a timer, not the main queue: libVLC 4 sets its video output up with blocks on the main
	// queue, which the run loop this waits in only drains outside a main queue block.
	[self performSelector:@selector(run) withObject:nil afterDelay:0];
}

- (void)run {
	report = [NSMutableString new];
	NSArray<NSString *> *args = NSProcessInfo.processInfo.arguments;
	BOOL seek = [args containsObject:@"--seek"];
#if __has_include(<VLCKit/VLCKit.h>)
	// --log: libVLC's own messages (module choices, decoder and display errors).
	if ([args containsObject:@"--log"]) {
		VLCConsoleLogger *logger = [VLCConsoleLogger new];
		logger.level = kVLCLogLevelDebug;
		VLCLibrary.sharedLibrary.loggers = @[logger];
	}
#endif
	NSMutableArray<NSString *> *clips = [NSMutableArray new];
	for (NSString *arg in [args subarrayWithRange:NSMakeRange(1, args.count - 1)])
		if (![arg hasPrefix:@"-"]) [clips addObject:arg];
	if (clips.count == 0) {
		NSString *dir = [NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:@"clips"];
		for (NSString *file in [[NSFileManager.defaultManager contentsOfDirectoryAtPath:dir error:nil] sortedArrayUsingSelector:@selector(compare:)])
			[clips addObject:[dir stringByAppendingPathComponent:file]];
	}
	say(@"screen: EDR headroom %.2f now, %.2f potential", headroomNow(), headroomPotential());
	for (NSString *clip in clips) [self play:clip seek:seek];
	say(failures ? @"FAIL: %d of %lu" : @"PASS: %d failures of %lu", failures, (unsigned long)clips.count);
	NSString *docs = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES).firstObject;
	[report writeToFile:[docs stringByAppendingPathComponent:@"hdr.txt"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
	exit(failures);
}

- (void)play:(NSString *)clip seek:(BOOL)seek {
	NSString *name = clip.lastPathComponent;
	NSURL *url = [NSURL fileURLWithPath:clip];
	NSRange split = [clip rangeOfString:@"="];
	if (split.location != NSNotFound) {
		name = [clip substringToIndex:split.location];
		url = [NSURL URLWithString:[clip substringFromIndex:NSMaxRange(split)]];
	}
	UIView *host = self.window.rootViewController.view;
	UIView *view = [[UIView alloc] initWithFrame:host.bounds];
	[host addSubview:view];
	VLCMediaPlayer *player = [[VLCMediaPlayer alloc] initWithOptions:@[]];
	player.drawable = view;
	VLCMedia *media = [VLCMedia mediaWithURL:url];
	// --opt=:<libVLC media option>, for example --opt=:no-audio
	for (NSString *arg in NSProcessInfo.processInfo.arguments)
		if ([arg hasPrefix:@"--opt="]) [media addOption:[arg substringFromIndex:6]];
	player.media = media;
	[player play];

	NSString *layerName = @"none", *transfer = nil;
	CGFloat headroom = 0;
	for (int tick = 0; tick < 100 && !transfer; tick++) {
		spin(0.1);
		NSMutableArray<CALayer *> *layers = [NSMutableArray new];
		layersOf(view.layer, layers);
		for (CALayer *layer in layers) {
			if ([NSStringFromClass([layer class]) isEqual:@"CAEAGLLayer"]) layerName = @"CAEAGLLayer";
			if (![layer isKindOfClass:[AVSampleBufferDisplayLayer class]]) continue;
			layerName = @"AVSampleBufferDisplayLayer";
			CVPixelBufferRef frame = [((AVSampleBufferDisplayLayer *)layer).sampleBufferRenderer copyDisplayedPixelBuffer];
			if (!frame) continue;
			CFTypeRef value = CVBufferCopyAttachment(frame, kCVImageBufferTransferFunctionKey, NULL);
			transfer = value ? (__bridge_transfer NSString *)value : @"untagged";
			CVPixelBufferRelease(frame);
			headroom = headroomNow();
		}
	}
	if ([NSProcessInfo.processInfo.arguments containsObject:@"--log"]) {
		NSMutableArray<CALayer *> *layers = [NSMutableArray new];
		layersOf(view.window.layer, layers);
		NSMutableArray *names = [NSMutableArray new];
		for (CALayer *layer in layers) [names addObject:NSStringFromClass([layer class])];
		say(@"layers: %@", [names componentsJoinedByString:@" "]);
	}
	if ([NSProcessInfo.processInfo.arguments containsObject:@"--trace"]) {
		spin(3);
		say(@"  3 s after the first frame: clock %d ms", player.time.intValue);
	}
	NSString *expected = expectedTransfer(name);
	BOOL ok = !expected || ([expected isEqual:@"SDR"] ? (transfer && !isHDRTransfer(transfer)) : [transfer isEqual:expected]);
	say(@"%@ %@: %@ layer, frame transfer %@, expected %@, EDR headroom %.2f", !expected ? @"info" : ok ? @"ok  " : @"FAIL",
		name, layerName, transfer ?: @"(no frame read)", expected ?: @"(not checked)", headroom);

	if (seek) {
		// Seek once the clock runs, as a viewer does: libVLC 4 drops a seek made before (--early tries it).
		if (![NSProcessInfo.processInfo.arguments containsObject:@"--early"])
			for (int tick = 0; tick < 150 && player.time.intValue < 2000; tick++) spin(0.1);
		int64_t length = player.media.length.intValue;
		int64_t target = length * 8 / 10;
		if ([NSProcessInfo.processInfo.arguments containsObject:@"--trace"])
			say(@"  before seek: clock %d ms, position %.4f", player.time.intValue, player.position);
		player.time = [VLCTime timeWithInt:(int)target];
		NSDate *asked = [NSDate date];
		int64_t at = 0;
		while ([asked timeIntervalSinceNow] > -30) {
			spin(0.2);
			at = player.time.intValue;
			if ([NSProcessInfo.processInfo.arguments containsObject:@"--trace"])
				say(@"  t+%.1f s: clock %lld ms, position %.4f", -[asked timeIntervalSinceNow], at, player.position);
			// The clock answers the target at once; a second past it, playback carried on from there.
			if (at >= target + 1000) break;
		}
		BOOL reached = at >= target + 1000;
#if __has_include(<VLCKit/VLCKit.h>)
		if ([NSProcessInfo.processInfo.arguments containsObject:@"--log"]) {
			VLCMediaStats st = player.media.statistics;
			say(@"stats: state %ld read %llu demux %llu decoded video %llu audio %llu displayed %llu late %llu lost %llu played audio %llu lost audio %llu",
				(long)player.state, st.readBytes, st.demuxReadBytes, st.decodedVideo, st.decodedAudio, st.displayedPictures,
				st.latePictures, st.lostPictures, st.playedAudioBuffers, st.lostAudioBuffers);
		}
#endif
		say(@"%@ %@: seek to %lld ms of %lld, playing on from it %@ after %.1f s (clock at %lld ms)", reached ? @"ok  " : @"FAIL", name,
			target, length, reached ? @"yes" : @"no", -[asked timeIntervalSinceNow], at);
		ok = ok && reached;
	}
	if (!ok) failures++;
	// libVLC 4 closes its video output on the main thread when the player goes away, so the last
	// reference must go on another thread: released on the main thread, it waits for itself forever.
	[player stop];
	__block VLCMediaPlayer *dying = player;
	player = nil;
	dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{ dying = nil; });
	spin(0.5);
	[view removeFromSuperview];
}

@end

int main(int argc, char **argv) {
	@autoreleasepool {
		return UIApplicationMain(argc, argv, nil, NSStringFromClass([Check class]));
	}
}
