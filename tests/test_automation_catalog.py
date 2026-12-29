"""Test the legacy forwarding contract without training, scanning or DB writes."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from scripts.check_automation_catalog import expected_shim, validate

ROOT = Path(__file__).resolve().parent.parent


def _posix_bash() -> str | None:
    """Return a POSIX-capable bash; prefer Git Bash over WSL on Windows."""
    if os.name != "nt":
        return shutil.which("bash")
    program_files = os.environ.get("ProgramFiles", "")
    candidates = [
        Path(program_files) / "Git" / "bin" / "bash.exe",
        Path(program_files) / "Git" / "usr" / "bin" / "bash.exe",
        Path(os.environ.get("ProgramFiles(x86)", "")) / "Git" / "bin" / "bash.exe",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return None


BASH = _posix_bash()


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.entry = {"entrypoint": "scripts/example.py",
                      "implementation": "planner/scripts/example.py",
                      "owner": "planner", "lifecycle": "test"}
        self.catalog = {"schema": 1, "entries": [self.entry]}
        self.tracked = {"scripts/example.py": "100644", "planner/scripts/example.py": "100644"}
        self.contents = {"scripts/example.py": expected_shim("planner/scripts/example.py")}

    def check(self):
        return validate(self.catalog, self.tracked, self.contents.__getitem__)

    def test_valid_catalog(self):
        self.assertEqual(self.check(), [])

    def test_missing_target(self):
        del self.tracked["planner/scripts/example.py"]
        self.assertIn("Missing tracked regular file: planner/scripts/example.py", self.check())

    def test_wrapper_drift(self):
        self.contents["scripts/example.py"] = "print('wrong target')"
        self.assertIn("Compatibility shim changed: scripts/example.py", self.check())

    def test_target_owner(self):
        self.entry["owner"] = "paper"
        self.assertIn("Implementation outside owner: planner/scripts/example.py", self.check())

    def test_traversal(self):
        self.entry["implementation"] = "../example.py"
        self.assertTrue(any("Invalid catalog path" in error for error in self.check()))

    def test_duplicate_mapping(self):
        self.catalog["entries"].append(dict(self.entry))
        self.assertIn("Duplicate entrypoint: scripts/example.py", self.check())


class ForwardingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="qtrust path with spaces ")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        scripts = self.root / "scripts"
        scripts.mkdir()
        (self.root / "planner/scripts").mkdir(parents=True)
        shutil.copyfile(ROOT / "scripts/_forward.py", scripts / "_forward.py")
        self.legacy = scripts / "example.py"
        self.target = self.root / "planner/scripts/example.py"
        self.legacy.write_text(expected_shim("planner/scripts/example.py"))
        self.target.write_text(
            'import json, os, sys\n'
            'from pathlib import Path\n'
            'VALUE = 23\n'
            'def helper(): return VALUE\n'
            'if __name__ == "__main__":\n'
            '    print(json.dumps([sys.argv[1:], os.getcwd(), os.getenv("TEST_FORWARD"), '
            'sys.flags.optimize, str(Path(__file__).resolve())]))\n'
            '    raise SystemExit(7)\n'
        )

    def test_cli_args_exit_cwd_flags_and_env(self):
        env = dict(os.environ, TEST_FORWARD="same value")
        args = ["a b", "--flag", "$literal"]
        direct = subprocess.run([sys.executable, "-O", str(self.target), *args],
                                cwd=self.root, env=env, capture_output=True, text=True)
        legacy = subprocess.run([sys.executable, "-O", str(self.legacy), *args],
                                cwd=self.root, env=env, capture_output=True, text=True)
        self.assertEqual(direct.returncode, 7)
        self.assertEqual(legacy.returncode, direct.returncode)
        self.assertEqual(legacy.stdout, direct.stdout)
        self.assertEqual(json.loads(legacy.stdout),
                         [args, str(self.root), "same value", 1, str(self.target)])

    def test_module_entrypoint(self):
        result = subprocess.run([sys.executable, "-m", "scripts.example", "hello"],
                                cwd=self.root, capture_output=True, text=True)
        self.assertEqual(result.returncode, 7)
        self.assertEqual(json.loads(result.stdout)[0], ["hello"])

    def test_normal_import(self):
        result = subprocess.run(
            [sys.executable, "-c", "import scripts.example as m; print(m.helper(), m.__file__)"],
            cwd=self.root, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), f"23 {self.target}")


    def test_dynamic_import_populates_original_module_without_sys_modules(self):
        # Import exactly like planner/tests/test_loo_shards.py: the legacy
        # scripts directory is not on sys.path, and the caller never registers
        # the module in sys.modules before executing it.
        harness = (
            "import importlib.util, sys; "
            "spec=importlib.util.spec_from_file_location('example_dynamic', sys.argv[1]); "
            "m=importlib.util.module_from_spec(spec); "
            "assert 'example_dynamic' not in sys.modules; "
            "spec.loader.exec_module(m); "
            "assert 'example_dynamic' not in sys.modules; "
            "assert m.helper() == 23; "
            "m.VALUE = 31; "
            "assert m.helper() == 31; "
            "assert m.helper.__globals__ is m.__dict__; "
            "print(m.__file__)"
        )
        result = subprocess.run([sys.executable, "-c", harness, str(self.legacy)],
                                cwd=self.root / "planner", capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), str(self.target))


class ActualEntryPointTests(unittest.TestCase):
    def compare(self, direct, legacy):
        with tempfile.TemporaryDirectory() as cwd:
            a = subprocess.run(direct, cwd=cwd, capture_output=True, text=True)
            b = subprocess.run(legacy, cwd=cwd, capture_output=True, text=True)
        self.assertEqual(a.returncode, 0, a.stderr)
        self.assertEqual(b.returncode, a.returncode, b.stderr)
        self.assertEqual(b.stdout, a.stdout)
        self.assertEqual(b.stderr, a.stderr)

    def test_paper_help(self):
        self.compare([sys.executable, str(ROOT / "paper/scripts/paper_near_dup.py"), "--help"],
                     [sys.executable, str(ROOT / "scripts/paper_near_dup.py"), "--help"])

    def test_synthetic_paper_audit_output_parity(self):
        with tempfile.TemporaryDirectory() as cwd:
            corpus = {"corpus": [
                {"source": f"repo{i}", "path": "sample.txt",
                 "code": "\n".join(f"identical sample line {j}" for j in range(7))}
                for i in range(5)
            ]}
            dataset = Path(cwd) / "code_corpus.json"
            dataset.write_text(json.dumps(corpus))
            out = Path(cwd) / "result.json"
            env = dict(os.environ, QTRUST_DATASETS_DIR=cwd)
            outputs = []
            for path in ("paper/scripts/paper_near_dup.py", "scripts/paper_near_dup.py"):
                result = subprocess.run([sys.executable, str(ROOT / path), "--out", str(out)],
                                        cwd=cwd, env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                outputs.append(out.read_bytes())
            self.assertEqual(outputs[0], outputs[1])
            self.assertEqual(json.loads(outputs[0])["n_eval"], 1)

    def test_planner_launchers_forward_identical_arguments_with_mocked_trainers(self):
        # No real training or GPU allocation: mock the only imported entrypoints.
        harness = (
            "import json, runpy, sys, types; "
            "sys.path.insert(0, sys.argv[1]); "
            "pkg=types.ModuleType('qtrust_planner'); "
            "sys.modules['qtrust_planner']=pkg; "
            "gpu=types.ModuleType('qtrust_planner.train_gpu'); "
            "rl=types.ModuleType('qtrust_planner.rl_agent'); "
            "gpu.train_gpu=lambda **kw: print(json.dumps(kw,sort_keys=True)); "
            "rl.train_agent_ppo=lambda **kw: print(json.dumps(kw,sort_keys=True)); "
            "sys.modules[gpu.__name__]=gpu; sys.modules[rl.__name__]=rl; "
            "target=sys.argv[2]; sys.argv=sys.argv[2:]; "
            "runpy.run_path(target,run_name='__main__')"
        )
        for name, args in (
            ("run_gnn_train.py", ["20", "2", "0.001", "0.01", "42", "mock.pt"]),
            ("run_rl_train.py", ["20", "mock.pt", "42"]),
        ):
            with self.subTest(name=name):
                pre = [sys.executable, "-c", harness, str(ROOT / "scripts")]
                self.compare(pre + [str(ROOT / "planner/scripts" / name)] + args,
                             pre + [str(ROOT / "scripts" / name)] + args)

    @unittest.skipUnless(BASH, "POSIX bash (Git Bash on Windows) is not installed")
    def test_backup_and_restore_help(self):
        assert BASH is not None
        for name in ("backup_postgres.sh", "verify_backup_restore.sh"):
            with self.subTest(name=name):
                self.compare([BASH, (ROOT / "ops/scripts" / name).as_posix(), "--help"],
                             [BASH, (ROOT / "scripts" / name).as_posix(), "--help"])


if __name__ == "__main__":
    unittest.main()
