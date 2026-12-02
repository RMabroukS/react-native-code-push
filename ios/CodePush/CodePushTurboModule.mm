// New Architecture glue: makes the existing CodePush module a TurboModule.
//
// The module itself stays in CodePush.m (shared with the legacy bridge). Its RCT_EXPORT_METHOD
// selectors match the NativeCodePushSpec protocol that React Native codegen generates from
// src/specs/NativeCodePush.ts (resolve:/reject: blocks, double for numbers). If the generated
// header is not available (legacy architecture, or codegen did not run), this file compiles to
// nothing and React Native uses the module through the legacy / interop path.

#import "CodePush.h"

#if defined(RCT_NEW_ARCH_ENABLED) && __has_include(<CodePushSpec/CodePushSpec.h>)
#import <CodePushSpec/CodePushSpec.h>

#pragma clang diagnostic push
// The protocol methods are implemented in CodePush.m (RCT_EXPORT_METHOD), not in this category.
#pragma clang diagnostic ignored "-Wprotocol"
#pragma clang diagnostic ignored "-Wobjc-protocol-method-implementation"

@interface CodePush (TurboModule) <NativeCodePushSpec>
@end

@implementation CodePush (TurboModule)

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeCodePushSpecJSI>(params);
}

@end

#pragma clang diagnostic pop

#endif
