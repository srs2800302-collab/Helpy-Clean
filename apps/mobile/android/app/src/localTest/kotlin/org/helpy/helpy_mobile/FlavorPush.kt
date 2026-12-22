package org.helpy.helpy_mobile

import android.content.Context

internal object FlavorPush {
    fun token(context: Context, accept: (String?) -> Unit) {
        accept("localtest_${DeviceNotifications.device(context)}")
    }
}
