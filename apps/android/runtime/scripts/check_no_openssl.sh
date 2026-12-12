#!/bin/sh
# check_no_openssl.sh <nm> <unstripped ELF> [mbedtls]
#
# Fails when the symbol table of a GPL-2.0-only program (git, git-remote-http) contains OpenSSL
# symbols, defined or undefined, or code from Mbed TLS's drivers/everest (Apache-2.0 only, disabled
# in the default configuration). With "mbedtls", it also fails unless the program contains Mbed
# TLS, so a libcurl built without TLS is caught too. ndk.sh runs it on the binaries before they are
# stripped, so linking OpenSSL back in fails the build.
set -eu
nm=$1 elf=$2 want=${3:-}

syms=$("$nm" "$elf" 2>/dev/null | awk '{ print $NF }') || { echo "check_no_openssl: cannot read $elf" >&2; exit 1; }
[ -n "$syms" ] || { echo "check_no_openssl: $elf has no symbol table (stripped?)" >&2; exit 1; }

# OpenSSL's public and internal prefixes, and its version-string marker.
openssl=$(printf '%s\n' "$syms" | grep -E \
  '^(OPENSSL_|OSSL_|ossl_|SSL_|SSL_CTX_|TLS_method|TLS_client_method|DTLS_|EVP_|CRYPTO_|BIO_|X509_|PEM_|ASN1_|ERR_|RAND_|BN_|EC_|RSA_|DH_|DSA_|HMAC_|SHA(1|224|256|384|512)_|i2d_|d2i_)' \
  || true)
everest=$(printf '%s\n' "$syms" | grep -E '^(Hacl_|mbedtls_everest_|mbedtls_x25519_)' || true)
if [ -n "$openssl" ] || [ -n "$everest" ]; then
  echo "check_no_openssl: $elf contains symbols it must not link:" >&2
  printf '%s\n' "$openssl" "$everest" | grep -v '^$' | sort -u | head -20 >&2
  exit 1
fi
if [ "$want" = mbedtls ] && ! printf '%s\n' "$syms" | grep -qx 'mbedtls_ssl_init'; then
  echo "check_no_openssl: $elf does not contain Mbed TLS (mbedtls_ssl_init)" >&2
  exit 1
fi
echo "check_no_openssl: $(basename "$elf") OK ($(printf '%s\n' "$syms" | wc -l | tr -d ' ') symbols${want:+, $want present})"
