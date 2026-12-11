/* Force-included (-include) into every source file of curl, libcurl, libgit2 and lg2 by
 * build-curl.sh and build-git.sh.
 * Binds the C standard streams, file descriptors 0-2, getenv and exit to the ios_system
 * command thread, so the command runs as a function inside the app: no fork, no process exit.
 * Same approach as ios_system's jq/ios-stdio.h; replaces the per-file edits of ios_system's
 * curl 8.1.2 fork. */
#ifndef NUPHOS_IOS_STDIO_H
#define NUPHOS_IOS_STDIO_H
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

extern __thread FILE *thread_stdin;
extern __thread FILE *thread_stdout;
extern __thread FILE *thread_stderr;
extern void ios_exit(int status) __attribute__((noreturn));
extern char *ios_getenv(const char *name);

static __inline__ int nr_ios_fd(int fd) {
    if (fd == 0) return fileno(thread_stdin);
    if (fd == 1) return fileno(thread_stdout);
    if (fd == 2) return fileno(thread_stderr);
    return fd;
}
static __inline__ int nr_ios_isatty(int fd) { return isatty(nr_ios_fd(fd)); }
static __inline__ void nr_ios_perror(const char *message) {
    fprintf(thread_stderr, "%s: %s\n", message, strerror(errno));
}
/* printf/puts/putchar/vprintf are functions that write to the process stdout, not macros
 * over `stdout`, so they need their own redirection (curl -V crashed on puts). */
static __inline__ int nr_ios_puts(const char *s) {
    return fputs(s, thread_stdout) < 0 ? EOF : fputc('\n', thread_stdout);
}

#undef stdin
#undef stdout
#undef stderr
#define stdin thread_stdin
#define stdout thread_stdout
#define stderr thread_stderr
#undef STDIN_FILENO
#undef STDOUT_FILENO
#undef STDERR_FILENO
#define STDIN_FILENO fileno(thread_stdin)
#define STDOUT_FILENO fileno(thread_stdout)
#define STDERR_FILENO fileno(thread_stderr)
#define printf(...) fprintf(thread_stdout, __VA_ARGS__)
#define vprintf(format, args) vfprintf(thread_stdout, format, args)
#define puts nr_ios_puts
#define putchar(c) fputc(c, thread_stdout)
#define perror nr_ios_perror
#define isatty nr_ios_isatty
#define getenv ios_getenv
#define exit ios_exit
#endif
