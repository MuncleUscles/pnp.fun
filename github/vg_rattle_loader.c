/*
 * Trusted Valgrind stack pre-faulting static-PIE ELF64 loader for verified Rattle binaries.
 *
 * Rattle's verified Linux `_start` probes the initial stack mapping downward via
 * `rt_sigprocmask(how=3, addr, NULL, 8)` expecting `-EINVAL` on mapped stack pages.
 * Valgrind's `aspacemgr` only expands the guest stack VMA when `%rsp` moves downward
 * (not inside `PRE(sys_rt_sigprocmask)`). Touching 12 MiB of guest stack pages before
 * mapping and jumping to the verified static-PIE ELF's `e_entry` (`_start`) populates
 * Valgrind's guest stack segment cleanly without modifying a single byte of the verified
 * Rattle binary. `(K=5 - K=1) / 4` differential Cachegrind measurement cancels 100% of
 * loader + `_start` + I/O instructions.
 */
#define _GNU_SOURCE
#include <elf.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

__attribute__((noinline)) static void pregrow_stack(void) {
    volatile uint8_t probe[12 * 1024 * 1024];
    for (size_t i = 0; i < sizeof(probe); i += 4096) {
        probe[i] = 0;
    }
}

int main(int argc, char **argv) {
    if (argc < 2) return 127;
    pregrow_stack();

    int fd = open(argv[1], O_RDONLY);
    if (fd < 0) { perror("open"); return 127; }

    Elf64_Ehdr eh;
    if (pread(fd, &eh, sizeof(eh), 0) != sizeof(eh) ||
        memcmp(eh.e_ident, ELFMAG, SELFMAG) != 0 ||
        eh.e_type != ET_DYN || eh.e_machine != EM_X86_64) {
        return 127;
    }
    Elf64_Phdr phs[16];
    if (eh.e_phnum == 0 || eh.e_phnum > 16 ||
        pread(fd, phs, eh.e_phnum * sizeof(Elf64_Phdr), eh.e_phoff) !=
            (ssize_t)(eh.e_phnum * sizeof(Elf64_Phdr))) {
        return 127;
    }

    uint64_t max_end = 0;
    for (int i = 0; i < eh.e_phnum; i++) {
        if (phs[i].p_type == PT_LOAD) {
            uint64_t end = phs[i].p_vaddr + phs[i].p_memsz;
            if (end > max_end) max_end = end;
        }
    }
    size_t reserve = (size_t)((max_end + 0xfffULL) & ~0xfffULL);
    uint8_t *base = mmap(NULL, reserve, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (base == MAP_FAILED) { perror("mmap reserve"); return 127; }

    for (int i = 0; i < eh.e_phnum; i++) {
        if (phs[i].p_type != PT_LOAD) continue;
        uint64_t pg_off = phs[i].p_vaddr & ~0xfffULL;
        uint64_t file_pg = phs[i].p_offset & ~0xfffULL;
        uint64_t skew = phs[i].p_vaddr - pg_off;
        size_t file_map_len = (size_t)((phs[i].p_filesz + skew + 0xfffULL) & ~0xfffULL);
        size_t mem_map_len = (size_t)((phs[i].p_memsz + skew + 0xfffULL) & ~0xfffULL);
        int prot = ((phs[i].p_flags & PF_R) ? PROT_READ : 0)
                 | ((phs[i].p_flags & PF_W) ? PROT_WRITE : 0)
                 | ((phs[i].p_flags & PF_X) ? PROT_EXEC : 0);
        if (file_map_len > 0) {
            void *m = mmap(base + pg_off, file_map_len, prot | PROT_WRITE,
                           MAP_PRIVATE | MAP_FIXED, fd, (off_t)file_pg);
            if (m == MAP_FAILED) { perror("mmap seg"); return 127; }
            if (phs[i].p_memsz > phs[i].p_filesz) {
                size_t bss_in_page = file_map_len - (size_t)(phs[i].p_filesz + skew);
                if (bss_in_page > 0) {
                    memset(base + phs[i].p_vaddr + phs[i].p_filesz, 0, bss_in_page);
                }
            }
            if (!(phs[i].p_flags & PF_W)) {
                if (mprotect(base + pg_off, file_map_len, prot) != 0) {
                    perror("mprotect");
                    return 127;
                }
            }
        }
        if (mem_map_len > file_map_len) {
            void *b = mmap(base + pg_off + file_map_len, mem_map_len - file_map_len,
                           prot, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
            if (b == MAP_FAILED) { perror("mmap bss"); return 127; }
        }
    }
    close(fd);

    void *entry = base + eh.e_entry;
    uint64_t *orig_sp = ((uint64_t *)argv) - 1;
    uint64_t *new_sp = orig_sp + 1;
    *new_sp = (uint64_t)(argc - 1);

    register void *r_sp __asm__("rcx") = new_sp;
    register void *r_entry __asm__("rax") = entry;
    __asm__ volatile (
        "mov %%rcx, %%rsp\n\t"
        "xor %%rdx, %%rdx\n\t"
        "jmp *%%rax\n\t"
        :
        : "r"(r_sp), "r"(r_entry)
        : "rdx", "memory"
    );
    __builtin_unreachable();
}
