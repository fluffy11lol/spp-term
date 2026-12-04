.PHONY: all help build start dev test docker-up docker-down clean

help:
	@echo "=========================================================="
	@echo "         UptimePulse Automation Makefile Commands         "
	@echo "=========================================================="
	@echo "  make install     - Install all backend dependencies"
	@echo "  make build       - Compile TypeScript backend to dist/"
	@echo "  make test        - Run automated unit & integration tests"
	@echo "  make start       - Start backend server on port 3001"
	@echo "  make docker-up   - Start full stack in Docker (Node + PostgreSQL)"
	@echo "  make docker-down - Stop Docker containers and clean network"
	@echo "  make report-pdf  - Recompile Word document to ГОСТ PDF"
	@echo "=========================================================="

install:
	cd backend && npm install

build:
	cd backend && npm run build

test:
	cd backend && npm run build && npx tsc test/system.test.ts --outDir test_dist && node test_dist/test/system.test.js

start:
	cd backend && node dist/server.js

docker-up:
	docker compose up -d --build

docker-down:
	docker compose down

report-pdf:
	soffice --headless --convert-to pdf --outdir . ПЗ.docx
	@echo "PDF recompiled successfully: ПЗ.pdf"
