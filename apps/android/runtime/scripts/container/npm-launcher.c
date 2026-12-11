// The phone runtime's `npm` command. Android runs only the APK's native libraries, not npm's own
// bin/npm script, so tools/npm links to this program, which runs the bundled node on npm's entry
// point: node "$NUPHOS_NPM_DIR/bin/npm-cli.js" ARGS...
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
  const char *dir = getenv("NUPHOS_NPM_DIR");
  if (!dir || !*dir) {
    fputs("npm: NUPHOS_NPM_DIR is not set; npm runs only inside the Nuphos phone runtime\n", stderr);
    return 127;
  }
  size_t size = strlen(dir) + sizeof "/bin/npm-cli.js";
  char *cli = malloc(size);
  char **args = calloc((size_t)argc + 2, sizeof *args);
  if (!cli || !args) {
    fputs("npm: out of memory\n", stderr);
    return 126;
  }
  snprintf(cli, size, "%s/bin/npm-cli.js", dir);
  args[0] = "node";
  args[1] = cli;
  for (int i = 1; i < argc; i++) args[i + 1] = argv[i];
  execvp("node", args);
  fprintf(stderr, "npm: cannot run node: %s\n", strerror(errno));
  return 126;
}
