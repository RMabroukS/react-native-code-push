require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

# The pod keeps the name "CodePush" (same as microsoft/react-native-code-push), so existing
# `#import <CodePush/CodePush.h>` / `import CodePush` lines keep working after the switch.
Pod::Spec.new do |s|
  s.name           = 'CodePush'
  s.version        = package['version']
  s.summary        = package['description']
  s.author         = package['author']
  s.license        = package['license']
  s.homepage       = package['homepage']
  s.source         = { :git => package['repository']['url'].sub(/^git\+/, ''), :tag => "v#{s.version}" }
  s.ios.deployment_target = '15.1'
  s.tvos.deployment_target = '15.1'
  s.preserve_paths = '*.js'
  s.library        = 'z'
  s.source_files   = 'ios/CodePush/*.{h,m,mm}'
  s.public_header_files = ['ios/CodePush/CodePush.h']
  s.resource_bundles = { 'CodePushPrivacyInfo' => ['ios/PrivacyInfo.xcprivacy'] }

  # DEFINES_MODULE lets Swift app delegates use `import CodePush`.
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }

  s.dependency 'SSZipArchive', '~> 2.5.5'
  # JWT is only used for code signing (CodePushPublicKey). Kept for the later code-signing phase.
  s.dependency 'JWT', '~> 3.0.0-beta.12'
  s.dependency 'Base64', '~> 1.1'

  if respond_to?(:install_modules_dependencies, true)
    # React Native 0.71+: adds React-Core, codegen (ReactCodegen) and the New Architecture flags
    # (RCT_NEW_ARCH_ENABLED), so ios/CodePush/CodePushTurboModule.mm is compiled as a TurboModule.
    install_modules_dependencies(s)
  else
    s.dependency 'React-Core'
  end
end
