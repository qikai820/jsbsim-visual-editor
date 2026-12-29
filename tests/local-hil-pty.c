// Linux integration fixture for the test supervisor only. No real ACM device
// can be opened. ACM31 is backed by a PTY owned by the test's MAVLink peer.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>

int open(const char *path, int flags, ...) {
    int (*original)(const char *, int, ...) = dlsym(RTLD_NEXT, "open");
    if (!strncmp(path, "/dev/ttyACM", 11)) {
        const char *pty = getenv("F210_TEST_PTY");
        if (strcmp(path, "/dev/ttyACM31") || !pty) {
            errno = ENOENT;
            return -1;
        }
        return original(pty, flags);
    }
    if ((flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE) {
        va_list args;
        va_start(args, flags);
        int mode = va_arg(args, int);
        va_end(args);
        return original(path, flags, mode);
    }
    return original(path, flags);
}
