"""Regression tests for architectural component contracts."""
import copy
import unittest

from scripts.check_component_boundaries import validate


class BoundaryTests(unittest.TestCase):
    def setUp(self):
        self.manifest = {
            "schema": 1,
            "components": [{
                "id": "inference",
                "kind": "service",
                "root": "services/inference",
                "entrypoints": ["Dockerfile", "app.py"],
                "path_policy": "relocated",
                "reason": "Compose-owned service",
            }],
            "managed_groups": {"services": {"root_files": ["README.md"]}},
            "retired_roots": ["inference"],
            "required_config_lines": {"compose.yml": ["context: ./services/inference"]},
        }
        self.tracked = {"services/README.md", "services/inference/Dockerfile",
                        "services/inference/app.py", "compose.yml"}
        self.config = {"compose.yml": "    context: ./services/inference\n"}

    def check(self):
        return validate(self.manifest, self.tracked, self.config.__getitem__)

    def test_complete_layout(self):
        self.assertEqual(self.check(), [])

    def test_missing_entrypoint(self):
        self.tracked.remove("services/inference/app.py")
        self.assertIn("Missing tracked entrypoint: services/inference/app.py", self.check())

    def test_stale_config(self):
        self.config["compose.yml"] = "    context: ./inference\n"
        self.assertTrue(any("Integration reference missing" in error for error in self.check()))

    def test_unowned_service(self):
        self.tracked.add("services/new_service/app.py")
        self.assertTrue(any("unexpected ['new_service']" in error for error in self.check()))

    def test_retired_path_reintroduced(self):
        self.tracked.add("inference/app.py")
        self.assertIn("Retired root reintroduced: inference", self.check())

    def test_overlapping_roots(self):
        new = copy.deepcopy(self.manifest["components"][0])
        new["id"] = "another"
        self.manifest["components"].append(new)
        self.assertIn("Overlapping component root: services/inference", self.check())

    def test_path_traversal_is_rejected(self):
        self.manifest["components"][0]["entrypoints"] = ["../outside.py"]
        self.assertIn("Invalid entrypoint: inference: ../outside.py", self.check())


if __name__ == "__main__":
    unittest.main()
