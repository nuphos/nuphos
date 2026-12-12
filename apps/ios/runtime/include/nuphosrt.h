#include <stdint.h>
int32_t nr_init(const char *root);
int32_t nr_command(const char *command);
char *nr_next_event(uint32_t timeout_ms);
void nr_free(char *ptr);
