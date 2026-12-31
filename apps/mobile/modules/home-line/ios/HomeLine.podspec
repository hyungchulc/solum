Pod::Spec.new do |s|
  s.name           = 'HomeLine'
  s.version        = '1.0.0'
  s.summary        = 'One TLS connection to the computer at home, known by its public key'
  s.license        = 'See LICENSE of Solum'
  s.author         = 'Solum'
  s.homepage       = 'https://github.com/hyungchulc/solum'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
