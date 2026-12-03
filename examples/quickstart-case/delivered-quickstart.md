# tinyq Quickstart

tinyq is a tiny command-line job queue for shell scripts.

## Install

```bash
pip install tinyq
```

## Usage

Add a job to the default queue:

```bash
tinyq push "python backup.py"
```

Run all queued jobs with four workers:

```bash
tinyq run --workers 4
```

List queued and finished jobs:

```bash
tinyq ls --all
```

## License

MIT
