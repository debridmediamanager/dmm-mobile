# VideoLAN's VLCKit 4 for iPhone, iPad and Apple TV in one framework, built by vlckit/build.sh from
# VLCKit 4.0.0-b1 and downloaded by vlckit/fetch.sh. The Podfile takes it from here
# (plugins/withVlcKit.js). libVLC 4 draws video into an AVSampleBufferDisplayLayer with the frames'
# HDR and Dolby Vision metadata, so HDR shows as HDR; VLCKit 3 tone-mapped it to SDR through OpenGL ES.
Pod::Spec.new do |s|
  s.name = 'VLCKit'
  s.version = '4.0.0-b1'
  s.summary = 'VLCKit 4.0.0-b1 for iOS and tvOS'
  s.homepage = 'https://code.videolan.org/videolan/VLCKit'
  s.license = 'LGPL-2.1-or-later'
  s.author = 'VideoLAN'
  s.source = { :git => 'https://code.videolan.org/videolan/VLCKit.git', :tag => '4.0.0-b1' }
  s.ios.deployment_target = '15.0'
  s.tvos.deployment_target = '15.0'
  raise 'VLCKit.xcframework is missing: run vlckit/fetch.sh' unless File.exist?(File.join(__dir__, 'VLCKit.xcframework'))
  s.vendored_frameworks = 'VLCKit.xcframework'
end
