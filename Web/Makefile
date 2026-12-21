# Run from the project root. Hosts can link their own presentation layer.
include version.mk
OUT ?= build/web
CORE := $(filter-out Core/debugger.c Core/sm83_disassembler.c Core/symbol_hash.c Core/cheats.c Core/cheat_search.c,$(wildcard Core/*.c))
FLAGS := -std=gnu11 -O3 -DNDEBUG -D_GNU_SOURCE -DGB_INTERNAL -DGB_DISABLE_TIMEKEEPING \
         -DGB_DISABLE_DEBUGGER -DGB_DISABLE_CHEATS -DGB_VERSION='"$(VERSION)"' -I. \
         -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createSameBoyModule -sALLOW_MEMORY_GROWTH \
         -sSTACK_SIZE=1048576 -sEXPORTED_RUNTIME_METHODS=FS,cwrap,HEAPU8,HEAP16 \
         --embed-file build/bin/BootROMs@/boot --no-entry

ifneq ($(SONIC_DIR),)
CORE += $(SONIC_DIR)/sonic.c
FLAGS += -DSB_WITH_SONIC -I$(SONIC_DIR)
endif

.PHONY: web test
web:
	$(MAKE) CONF=release bootroms
	mkdir -p $(OUT)
	emcc $(FLAGS) $(CORE) Web/core.c $(WEB_EXTRAS) -o $(OUT)/sameboy-core.mjs
	cp Web/sameboy.mjs LICENSE $(OUT)/
ifneq ($(SONIC_DIR),)
	cp $(SONIC_DIR)/LICENSE $(OUT)/LICENSE-Sonic
endif

test: web
	node --test Web/test.mjs
