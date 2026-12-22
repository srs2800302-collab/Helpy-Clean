# LocalTest release instrumentation runs in the same process as the minified
# target. Its separately compiled Kotlin test needs the original stdlib ABI,
# including functions that production code alone does not reach.
# This file is applied only to the localTest product flavor.
-keep class kotlin.** { *; }

# Preserve the native test entry points, including branches reached only by
# the controlled instrumentation, and their Flutter bridge signature types.
-keep class org.helpy.helpy_mobile.DeviceNotifications { *; }
-keep class org.helpy.helpy_mobile.OneShotLocation { *; }
-keep class io.flutter.plugin.common.MethodCall { *; }
-keep interface io.flutter.plugin.common.MethodChannel$Result { *; }
