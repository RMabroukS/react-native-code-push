#import "CodePush.h"

static NSString *const TelemetryDirectoryName = @"CodePushTelemetry";
static NSString *const NativeCrashKey = @"nativeCrash";
static const NSUInteger MaxValueBytes = 512 * 1024;
static const NSUInteger MaxStackFrames = 64;

static NSUncaughtExceptionHandler *previousExceptionHandler = NULL;
static BOOL crashHandlerInstalled = NO;

static void CodePushUncaughtExceptionHandler(NSException *exception);

@implementation CodePushTelemetryStore

+ (NSString *)directoryPath
{
    return [[CodePush getApplicationSupportDirectory] stringByAppendingPathComponent:TelemetryDirectoryName];
}

+ (NSString *)pathForKey:(NSString *)key
{
    if (![key isKindOfClass:[NSString class]] || key.length == 0 || key.length > 64) {
        return nil;
    }
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:
                               @"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"];
    if ([key rangeOfCharacterFromSet:[allowed invertedSet]].location != NSNotFound) {
        return nil;
    }
    return [[self directoryPath] stringByAppendingPathComponent:[key stringByAppendingString:@".json"]];
}

+ (NSString *)storedValueForKey:(NSString *)key
{
    @try {
        @synchronized (self) {
            NSString *path = [self pathForKey:key];
            if (!path) {
                return @"";
            }
            NSData *data = [NSData dataWithContentsOfFile:path];
            if (!data || data.length > MaxValueBytes) {
                return @"";
            }
            NSString *value = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
            return value ?: @"";
        }
    } @catch (NSException *e) {
        return @"";
    }
}

+ (BOOL)storeValue:(NSString *)value forKey:(NSString *)key
{
    @try {
        @synchronized (self) {
            NSString *path = [self pathForKey:key];
            if (!path) {
                return NO;
            }
            NSFileManager *fileManager = [NSFileManager defaultManager];
            if (![value isKindOfClass:[NSString class]] || value.length == 0) {
                if ([fileManager fileExistsAtPath:path]) {
                    return [fileManager removeItemAtPath:path error:nil];
                }
                return YES;
            }
            NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
            if (!data || data.length > MaxValueBytes) {
                return NO;
            }
            NSString *directory = [self directoryPath];
            if (![fileManager fileExistsAtPath:directory]) {
                if (![fileManager createDirectoryAtPath:directory withIntermediateDirectories:YES attributes:nil error:nil]) {
                    return NO;
                }
            }
            return [data writeToFile:path options:NSDataWritingAtomic error:nil];
        }
    } @catch (NSException *e) {
        return NO;
    }
}

+ (NSNumber *)crashReportingSetting
{
    id value = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CodePushCrashReporting"];
    if ([value isKindOfClass:[NSNumber class]]) {
        return @([value boolValue]);
    }
    if ([value isKindOfClass:[NSString class]]) {
        return @(![[(NSString *)value lowercaseString] isEqualToString:@"false"] && ![(NSString *)value isEqualToString:@"NO"]);
    }
    return nil;
}

+ (NSNumber *)crashSampleRateSetting
{
    id value = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CodePushCrashSampleRate"];
    if ([value isKindOfClass:[NSNumber class]]) {
        return @([value doubleValue]);
    }
    if ([value isKindOfClass:[NSString class]] && [(NSString *)value length] > 0) {
        return @([(NSString *)value doubleValue]);
    }
    return nil;
}

+ (void)installCrashHandlerIfEnabled
{
#ifdef DEBUG
    return;
#else
    @try {
        @synchronized (self) {
            if (crashHandlerInstalled) {
                return;
            }
            NSNumber *setting = [self crashReportingSetting];
            if (setting && ![setting boolValue]) {
                return;
            }
            crashHandlerInstalled = YES;
            previousExceptionHandler = NSGetUncaughtExceptionHandler();
            NSSetUncaughtExceptionHandler(&CodePushUncaughtExceptionHandler);
        }
    } @catch (NSException *e) {
        // Never interfere with the app.
    }
#endif
}

+ (void)recordException:(NSException *)exception
{
    NSString *name = exception.name ?: @"NSException";
    // JS fatal errors surface as RCTFatalException: the JS handler already queued them.
    if ([name hasPrefix:@"RCTFatalException"]) {
        return;
    }
    NSArray<NSString *> *symbols = exception.callStackSymbols ?: @[];
    if (symbols.count > MaxStackFrames) {
        symbols = [symbols subarrayWithRange:NSMakeRange(0, MaxStackFrames)];
    }
    NSString *reason = exception.reason ?: @"";
    if (reason.length > 1024) {
        reason = [reason substringToIndex:1024];
    }
    NSDictionary *crash = @{
        @"type": name,
        @"message": reason,
        @"stack": [symbols componentsJoinedByString:@"\n"],
        @"thread": [NSThread isMainThread] ? @"main" : @"background",
        @"time": @((long long)([[NSDate date] timeIntervalSince1970] * 1000)),
        @"platform": @"ios",
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:crash options:0 error:nil];
    if (json) {
        NSString *value = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
        [self storeValue:value forKey:NativeCrashKey];
    }
}

@end

static void CodePushUncaughtExceptionHandler(NSException *exception)
{
    @try {
        [CodePushTelemetryStore recordException:exception];
    } @catch (NSException *ignored) {
    }
    if (previousExceptionHandler) {
        previousExceptionHandler(exception);
    }
}
