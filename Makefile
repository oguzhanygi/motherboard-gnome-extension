UUID = motherboard@oguzhanygi.github.io
DOMAIN = motherboard
INSTALL_DIR = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
LANGS = tr de fr es ja pt_BR zh_CN ru it ko pl uk nl ar

.PHONY: all schemas translations pot install uninstall pack clean

all: schemas translations

schemas:
	glib-compile-schemas schemas/

translations:
	@for lang in $(LANGS); do \
		mkdir -p locale/$$lang/LC_MESSAGES; \
		msgfmt --check -o locale/$$lang/LC_MESSAGES/$(DOMAIN).mo po/$$lang.po; \
	done

pot:
	xgettext --from-code=UTF-8 --language=JavaScript --package-name=Motherboard \
		--package-version=1.0 --copyright-holder="Motherboard Contributors" \
		--msgid-bugs-address="https://github.com/oguzhanygi/motherboard-gnome-extension/issues" \
		--keyword=_ --keyword=N_ \
		--output=po/$(DOMAIN).pot extension.js prefs.js lib/*.js lib/ui/*.js

install: pack
	gnome-extensions install --force "$(UUID).shell-extension.zip"
	glib-compile-schemas "$(INSTALL_DIR)/schemas"
	@echo "Installed $(UUID). If Wayland hasn't registered it yet, log out and back in, then run:"
	@echo "  gnome-extensions enable $(UUID)"

uninstall:
	rm -rf "$(INSTALL_DIR)"
	@echo "Removed $(INSTALL_DIR)"

pack: translations
	glib-compile-schemas --strict --dry-run schemas/
	rm -f "$(UUID).shell-extension.zip"
	zip -r "$(UUID).shell-extension.zip" \
		metadata.json LICENSE extension.js prefs.js stylesheet.css \
		lib data icons schemas/org.gnome.shell.extensions.motherboard.gschema.xml \
		locale
	@echo "Created $(UUID).shell-extension.zip"

clean:
	rm -rf locale schemas/gschemas.compiled "$(UUID).shell-extension.zip"
