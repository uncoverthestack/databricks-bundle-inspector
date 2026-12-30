import { describe, test, expect, beforeAll, afterAll } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildTaskNodeData, containsTemplate } from "../../../bundle/resources/task.js";

let bundleRoot: string;

beforeAll(async () => {
  bundleRoot = await mkdtemp(path.join(tmpdir(), "bdi-task-test-"));
  await writeFile(path.join(bundleRoot, "notebook.py"), "# notebook", "utf8");
  await writeFile(path.join(bundleRoot, "query.sql"), "SELECT 1", "utf8");
  await writeFile(path.join(bundleRoot, "git_notebook.py"), "# git", "utf8");
  await writeFile(path.join(bundleRoot, "lib.whl"), "", "utf8");
  await mkdir(path.join(bundleRoot, "resources"));
});

afterAll(async () => {
  await rm(bundleRoot, { recursive: true, force: true });
});

function rawJob(
  params: Array<{ name: string; default?: string }> = [],
): Record<string, unknown> {
  return { parameters: params };
}

/** A job with a `git_source`: only then does the CLI read a task's `source: GIT` (#521). */
function gitJob(): Record<string, unknown> {
  return { ...rawJob(), git_source: { git_url: "https://github.com/acme/demo", git_provider: "gitHub", git_branch: "main" } };
}

// --- taskType detection ---

describe("buildTaskNodeData — taskType", () => {
  test("notebook_task → notebook", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("notebook");
  });

  test("clean_rooms_notebook_task → notebook", () => {
    const result = buildTaskNodeData(
      { clean_rooms_notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("notebook");
  });

  test("sql_task → sql", () => {
    const result = buildTaskNodeData(
      { sql_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("sql");
  });

  test("spark_python_task → spark_python", () => {
    const result = buildTaskNodeData(
      { spark_python_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("spark_python");
  });

  test("python_wheel_task → python_wheel", () => {
    const result = buildTaskNodeData(
      { python_wheel_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("python_wheel");
  });

  test("pipeline_task → pipeline", () => {
    const result = buildTaskNodeData(
      { pipeline_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("pipeline");
  });

  test("run_job_task → run_job", () => {
    const result = buildTaskNodeData(
      { run_job_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("run_job");
  });

  test("dbt_task → dbt", () => {
    const result = buildTaskNodeData(
      { dbt_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("dbt");
  });

  test("condition_task → condition", () => {
    const result = buildTaskNodeData(
      { condition_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("condition");
  });

  test("for_each_task → for_each", () => {
    const result = buildTaskNodeData(
      { for_each_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("for_each");
  });

  test("dashboard_task → dashboard", () => {
    const result = buildTaskNodeData(
      { dashboard_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("dashboard");
  });

  test("no recognised task type → unknown", () => {
    const result = buildTaskNodeData({}, rawJob(), "job-1", "t", bundleRoot);
    expect(result.taskType).toBe("unknown");
  });
});

describe("buildTaskNodeData — fileReferences", () => {
  // #518: the CLI reads a path from the folder of the YAML file that writes it, never from
  // the bundle root too (checked on CLI 0.299.0, 1.15.0 and 1.27.0).
  test("a path written from the bundle root in resources/job.yml is not found, as in the CLI", () => {
    const resources = path.join(bundleRoot, "resources");
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "notebook.py" }, libraries: [{ whl: "lib.whl" }] },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
      path.join(resources, "job.yml"),
      resources,
    );
    expect(result.fileReferences[0]).toMatchObject({ exists: false, resolvedPath: path.join(resources, "notebook.py") });
    expect(result.libraryReferences[0]).toMatchObject({ exists: false, resolvedPath: path.join(resources, "lib.whl") });
  });

  test("the same path written from resources/job.yml's own folder is found", () => {
    const resources = path.join(bundleRoot, "resources");
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "../notebook.py" }, libraries: [{ whl: "../lib.whl" }] },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
      path.join(resources, "job.yml"),
      resources,
    );
    expect(result.fileReferences[0]?.exists).toBe(true);
    expect(result.libraryReferences[0]?.exists).toBe(true);
  });

  test("a Git notebook is still read from the top of the repo, wherever its YAML is", () => {
    const resources = path.join(bundleRoot, "resources");
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "git_notebook", source: "GIT" } },
      gitJob(),
      "job-1",
      "t",
      bundleRoot,
      path.join(resources, "job.yml"),
      resources,
    );
    expect(result.fileReferences[0]).toMatchObject({ exists: true, resolvedPath: path.join(bundleRoot, "git_notebook.py") });
  });

  test("notebook_task with existing local file → exists true", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "notebook.py" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences).toHaveLength(1);
    expect(result.fileReferences[0]?.referenceType).toBe("notebook");
    expect(result.fileReferences[0]?.exists).toBe(true);
    expect(result.fileReferences[0]?.resolvedPath).toBe(
      path.join(bundleRoot, "notebook.py"),
    );
  });

  test("notebook_task source GIT resolves extensionless notebook paths locally", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "git_notebook", source: "GIT" } },
      gitJob(),
      "job-1",
      "t",
      bundleRoot,
    );

    expect(result.fileReferences[0]?.exists).toBe(true);
    expect(result.fileReferences[0]?.source).toBe("GIT");
    expect(result.fileReferences[0]?.resolvedPath).toBe(
      path.join(bundleRoot, "git_notebook.py"),
    );
  });

  test("notebook_task source GIT prefers an exact local path before extension probing", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "notebook.py", source: "GIT" } },
      gitJob(),
      "job-1",
      "t",
      bundleRoot,
    );

    expect(result.fileReferences[0]?.exists).toBe(true);
    expect(result.fileReferences[0]?.resolvedPath).toBe(
      path.join(bundleRoot, "notebook.py"),
    );
  });

  // #521: without git_source the CLI reads the path as a local file, and deploy refuses the setting.
  test("source: GIT in a job without git_source is read as a local path and marked", () => {
    const resources = path.join(bundleRoot, "resources");
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "../git_notebook", source: "GIT" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
      path.join(resources, "job.yml"),
      resources,
    );
    expect(result.fileReferences[0]).toMatchObject({
      source: undefined,
      strayGitSource: true,
      exists: false,
      notebookProblem: { kind: "missing_extension", suggestedPath: "../git_notebook.py" },
    });
  });

  test("source: GIT on Python and SQL file tasks without git_source is marked too", () => {
    const resources = path.join(bundleRoot, "resources");
    const result = buildTaskNodeData(
      { spark_python_task: { python_file: "../notebook.py", source: "GIT" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
      path.join(resources, "job.yml"),
      resources,
    );
    expect(result.fileReferences[0]).toMatchObject({ strayGitSource: true, exists: true });
    const sql = buildTaskNodeData(
      { sql_task: { file: { path: "../query.sql", source: "GIT" } } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
      path.join(resources, "job.yml"),
      resources,
    );
    expect(sql.fileReferences[0]).toMatchObject({ strayGitSource: true, exists: true });
  });

  test("source: GIT in a job with git_source is not marked", () => {
    const result = buildTaskNodeData(
      { spark_python_task: { python_file: "notebook.py", source: "GIT" } },
      gitJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences[0]?.strayGitSource).toBeUndefined();
  });

  // #524: the issue check needs a Python or SQL file's own source, as a notebook's has.
  test("Python and SQL file tasks keep their source", () => {
    const python = buildTaskNodeData(
      { spark_python_task: { python_file: "../run.py", source: "WORKSPACE" } },
      gitJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(python.fileReferences[0]?.source).toBe("WORKSPACE");
    const sql = buildTaskNodeData(
      { sql_task: { file: { path: "q.sql", source: "GIT" } } },
      gitJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(sql.fileReferences[0]?.source).toBe("GIT");
  });

  test("notebook_task source omitted requires exact local path", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "git_notebook" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );

    expect(result.fileReferences[0]?.exists).toBe(false);
    expect(result.fileReferences[0]?.source).toBeUndefined();
    expect(result.fileReferences[0]?.resolvedPath).toBe(
      path.join(bundleRoot, "git_notebook"),
    );
  });

  test("notebook_task source WORKSPACE requires exact local path", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "git_notebook", source: "WORKSPACE" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );

    expect(result.fileReferences[0]?.exists).toBe(false);
    expect(result.fileReferences[0]?.source).toBe("WORKSPACE");
    expect(result.fileReferences[0]?.resolvedPath).toBe(
      path.join(bundleRoot, "git_notebook"),
    );
  });

  test("notebook_task with missing local file → exists false", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "missing.py" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences[0]?.exists).toBe(false);
    expect(result.fileReferences[0]?.resolvedPath).toBe(
      path.join(bundleRoot, "missing.py"),
    );
  });

  test("workspace path → resolvedPath undefined, exists false", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "/Workspace/my/notebook" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences[0]?.resolvedPath).toBeUndefined();
    expect(result.fileReferences[0]?.exists).toBe(false);
  });

  test("template expression → resolvedPath undefined, exists false", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "${var.notebook_path}" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences[0]?.resolvedPath).toBeUndefined();
    expect(result.fileReferences[0]?.exists).toBe(false);
  });

  test("spark_python_task python_file → python_script referenceType", () => {
    const result = buildTaskNodeData(
      { spark_python_task: { python_file: "notebook.py" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences).toHaveLength(1);
    expect(result.fileReferences[0]?.referenceType).toBe("python_script");
    expect(result.fileReferences[0]?.exists).toBe(true);
  });

  test("sql_task file.path → sql referenceType", () => {
    const result = buildTaskNodeData(
      { sql_task: { file: { path: "query.sql" } } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences).toHaveLength(1);
    expect(result.fileReferences[0]?.referenceType).toBe("sql");
    expect(result.fileReferences[0]?.exists).toBe(true);
  });

  test("dbt_task project_directory → dbt_project referenceType", () => {
    const result = buildTaskNodeData(
      { dbt_task: { project_directory: "dbt_project" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences).toHaveLength(1);
    expect(result.fileReferences[0]?.referenceType).toBe("dbt_project");
    expect(result.fileReferences[0]?.path).toBe("dbt_project");
  });

  test.each([
    ["python_wheel_task", { python_wheel_task: { package_name: "my_pkg" } }],
    [
      "spark_jar_task",
      { spark_jar_task: { main_class_name: "com.acme.Main" } },
    ],
    ["pipeline_task", { pipeline_task: { pipeline_id: "pipeline_id" } }],
    ["run_job_task", { run_job_task: { job_id: "job_id" } }],
    [
      "condition_task",
      { condition_task: { op: "EQUAL_TO", left: "1", right: "1" } },
    ],
    ["for_each_task", { for_each_task: { inputs: "[]" } }],
    ["dashboard_task", { dashboard_task: { dashboard_id: "dashboard_id" } }],
    [
      "dbt_task without project_directory",
      { dbt_task: { commands: ["dbt run"] } },
    ],
  ])("%s without local path field → empty fileReferences", (_name, rawTask) => {
    const result = buildTaskNodeData(
      rawTask,
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences).toHaveLength(0);
  });

  test("yamlPath includes taskKey", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "notebook.py" } },
      rawJob(),
      "job-1",
      "my_task",
      bundleRoot,
    );
    expect(result.fileReferences[0]?.yamlPath).toBe(
      "tasks.my_task.notebook_task.notebook_path",
    );
  });
});

// --- variableReferences ---

describe("buildTaskNodeData — variableReferences", () => {
  test("finds ${var.xxx} in notebook path", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "${var.nb_path}" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    const varRef = result.variableReferences.find(
      (r) => r.variableName === "nb_path",
    );
    expect(varRef).toBeDefined();
    expect(varRef?.expression).toBe("${var.nb_path}");
  });

  test("finds multiple distinct variable refs across a task", () => {
    const result = buildTaskNodeData(
      {
        notebook_task: {
          notebook_path: "${var.nb_path}",
          base_parameters: { env: "${var.env}" },
        },
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    const names = result.variableReferences.map((r) => r.variableName);
    expect(names).toContain("nb_path");
    expect(names).toContain("env");
  });

  test("a variable whose name holds another reference is one, and so is the variable inside it (#1378)", () => {
    const rawTask = { task_key: "t1", notebook_task: { notebook_path: "/n", base_parameters: { a: "${var.cat_${bundle.target}}", b: "${var.bucket_${var.region}}/${var.plain}" } } };
    expect(buildTaskNodeData(rawTask, {}, "job-1", "t1", "/b").variableReferences.map((ref) => ref.variableName)).toEqual([
      "cat_${bundle.target}", "bucket_${var.region}", "region", "plain",
    ]);
  });

  test("no variable expressions → empty variableReferences", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "notebook.py" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.variableReferences).toHaveLength(0);
  });
});

// --- resourceReferences ---

describe("buildTaskNodeData — resourceReferences", () => {
  test("finds ${resources.pipelines.my_pipeline.id}", () => {
    const result = buildTaskNodeData(
      {
        pipeline_task: { pipeline_id: "${resources.pipelines.my_pipeline.id}" },
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.resourceReferences).toHaveLength(1);
    expect(result.resourceReferences[0]?.resourceType).toBe("pipelines");
    expect(result.resourceReferences[0]?.resourceName).toBe("my_pipeline");
    expect(result.resourceReferences[0]?.field).toBe("id");
  });

  test("no resource expressions → empty resourceReferences", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "notebook.py" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.resourceReferences).toHaveLength(0);
  });
});

// --- libraryReferences ---

describe("buildTaskNodeData — libraryReferences", () => {
  test("pypi library → isLocal false, exists undefined", () => {
    const result = buildTaskNodeData(
      {
        notebook_task: {},
        libraries: [{ pypi: { package: "pandas==2.0.0" } }],
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.libraryReferences).toHaveLength(1);
    expect(result.libraryReferences[0]?.libraryType).toBe("pypi");
    expect(result.libraryReferences[0]?.identifier).toBe("pandas==2.0.0");
    expect(result.libraryReferences[0]?.isLocal).toBe(false);
    expect(result.libraryReferences[0]?.exists).toBeUndefined();
  });

  test("maven library → identifier is coordinates string", () => {
    const result = buildTaskNodeData(
      {
        notebook_task: {},
        libraries: [{ maven: { coordinates: "com.example:lib:1.0" } }],
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.libraryReferences[0]?.libraryType).toBe("maven");
    expect(result.libraryReferences[0]?.identifier).toBe("com.example:lib:1.0");
  });

  test("local whl that exists → isLocal true, exists true", async () => {
    const whlPath = path.join(bundleRoot, "my_pkg-1.0-py3-none-any.whl");
    await writeFile(whlPath, "", "utf8");

    const result = buildTaskNodeData(
      {
        notebook_task: {},
        libraries: [{ whl: "my_pkg-1.0-py3-none-any.whl" }],
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.libraryReferences[0]?.isLocal).toBe(true);
    expect(result.libraryReferences[0]?.exists).toBe(true);
    expect(result.libraryReferences[0]?.resolvedPath).toBe(whlPath);
  });

  test("local whl that does not exist → isLocal true, exists false", () => {
    const result = buildTaskNodeData(
      { notebook_task: {}, libraries: [{ whl: "missing.whl" }] },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.libraryReferences[0]?.isLocal).toBe(true);
    expect(result.libraryReferences[0]?.exists).toBe(false);
  });

  test("dbfs whl → isLocal false, exists undefined", () => {
    const result = buildTaskNodeData(
      {
        notebook_task: {},
        libraries: [{ whl: "dbfs:/FileStore/libs/pkg.whl" }],
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.libraryReferences[0]?.isLocal).toBe(false);
    expect(result.libraryReferences[0]?.exists).toBeUndefined();
  });

  test("no libraries field → empty libraryReferences", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.libraryReferences).toHaveLength(0);
  });
});

// --- taskParameterReferences ---

describe("buildTaskNodeData — taskParameterReferences", () => {
  test("extracts base_parameters from notebook_task", () => {
    const result = buildTaskNodeData(
      {
        notebook_task: {
          notebook_path: "notebook.py",
          base_parameters: { env: "prod" },
        },
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskParameterReferences).toHaveLength(1);
    expect(result.taskParameterReferences[0]?.name).toBe("env");
    expect(result.taskParameterReferences[0]?.value).toBe("prod");
  });

  test("hard-coded value with no job default → confidence HIGH", () => {
    const result = buildTaskNodeData(
      { notebook_task: { base_parameters: { mode: "append" } } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskParameterReferences[0]?.confidence).toBe("HIGH");
    expect(result.taskParameterReferences[0]?.containsVariableRef).toBe(false);
  });

  test("value contains ${var.xxx} → confidence LOW, containsVariableRef true", () => {
    const result = buildTaskNodeData(
      { notebook_task: { base_parameters: { env: "${var.environment}" } } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskParameterReferences[0]?.confidence).toBe("LOW");
    expect(result.taskParameterReferences[0]?.containsVariableRef).toBe(true);
  });

  test("job has matching param default → confidence MEDIUM", () => {
    const result = buildTaskNodeData(
      { notebook_task: { base_parameters: { env: "prod" } } },
      rawJob([{ name: "env", default: "dev" }]),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskParameterReferences[0]?.confidence).toBe("MEDIUM");
    expect(result.taskParameterReferences[0]?.jobParameterDefault).toBe("dev");
  });

  test("{{job.parameters.xxx}} value → isOverriddenByJob true", () => {
    const result = buildTaskNodeData(
      { notebook_task: { base_parameters: { env: "{{job.parameters.env}}" } } },
      rawJob([{ name: "env", default: "dev" }]),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskParameterReferences[0]?.isOverriddenByJob).toBe(true);
    expect(result.taskParameterReferences[0]?.effectiveValue).toBe("dev");
  });

  // Issue 537: a job parameter wins over a task parameter with the same name
  // (https://docs.databricks.com/aws/en/jobs/job-parameters).
  test("a job parameter with the same name wins: the task's value is not used", () => {
    const ref = buildTaskNodeData(
      { notebook_task: { base_parameters: { env: "prod" } } },
      rawJob([{ name: "env", default: "dev" }]),
      "job-1",
      "t",
      bundleRoot,
    ).taskParameterReferences[0];
    expect(ref).toMatchObject({ isOverriddenByJob: true, ignoredByJob: true, jobParameterName: "env", effectiveValue: "dev" });
    // A job parameter with no default is deployed as `""` and still wins (live, issue 820).
    const noDefault = buildTaskNodeData(
      { notebook_task: { base_parameters: { env: "prod" } } },
      rawJob([{ name: "env" }]),
      "job-1",
      "t",
      bundleRoot,
    ).taskParameterReferences[0];
    expect(noDefault).toMatchObject({ ignoredByJob: true, effectiveValue: "" });
  });

  // `bundle validate` keeps `default: ""` and leaves a missing default out (CLI v1.30.0, issue 591).
  test("an empty or missing job default is a known empty value", () => {
    const refs = buildTaskNodeData(
      { notebook_task: { base_parameters: { alone: "{{job.parameters.empty}}", joined: "x{{job.parameters.empty}}y", empty: "task value", other: "{{job.parameters.unset}}", unknown: "{{job.parameters.nope}}", blank: "" } } },
      rawJob([{ name: "empty", default: "" }, { name: "unset" }]),
      "job-1",
      "t",
      bundleRoot,
    ).taskParameterReferences;
    expect(refs.map((ref) => [ref.name, ref.jobParameterDefault, ref.effectiveValue])).toEqual([
      ["alone", "", ""],
      ["joined", "", "xy"],
      // A job parameter with the same name wins, empty or not.
      ["empty", "", ""],
      ["other", undefined, ""],
      ["unknown", undefined, undefined],
      ["blank", undefined, ""],
    ]);
  });

  test("a value naming another job parameter takes that parameter's default", () => {
    const refs = buildTaskNodeData(
      { notebook_task: { base_parameters: { env: "{{job.parameters.stage}}", path: "/data/{{job.parameters.stage}}/in", other: "{{job.parameters.unset}}" } } },
      rawJob([{ name: "stage", default: "qa" }]),
      "job-1",
      "t",
      bundleRoot,
    ).taskParameterReferences;
    expect(refs.map((ref) => [ref.name, ref.jobParameterName, ref.ignoredByJob ?? false, ref.effectiveValue])).toEqual([
      ["env", "stage", false, "qa"],
      ["path", "stage", false, "/data/qa/in"],
      // A job parameter the job doesn't define: no value to show.
      ["other", "unset", false, undefined],
    ]);
  });

  test("no base_parameters → empty taskParameterReferences", () => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: "notebook.py" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskParameterReferences).toHaveLength(0);
  });

  test("yamlPath includes taskKey and payload key", () => {
    const result = buildTaskNodeData(
      { notebook_task: { base_parameters: { env: "prod" } } },
      rawJob(),
      "job-1",
      "my_task",
      bundleRoot,
    );
    expect(result.taskParameterReferences[0]?.yamlPath).toBe(
      "tasks.my_task.notebook_task.base_parameters.env",
    );
  });
});

// --- jobParameterReferences ---

describe("buildTaskNodeData — jobParameterReferences", () => {
  test("extracts all job parameters", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob([
        { name: "env", default: "dev" },
        { name: "limit", default: "100" },
      ]),
      "job-1",
      "my_task",
      bundleRoot,
    );
    expect(result.jobParameterReferences).toHaveLength(2);
    expect(result.jobParameterReferences[0]?.name).toBe("env");
    expect(result.jobParameterReferences[0]?.default).toBe("dev");
    expect(result.jobParameterReferences[0]?.referencedByTasks).toEqual([
      "my_task",
    ]);
  });

  test("parameter with no default → hasRuntimeOnlyUsage true", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob([{ name: "run_id" }]),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.jobParameterReferences[0]?.hasRuntimeOnlyUsage).toBe(true);
  });

  test("parameter with default → hasRuntimeOnlyUsage false", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob([{ name: "env", default: "dev" }]),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.jobParameterReferences[0]?.hasRuntimeOnlyUsage).toBe(false);
  });

  test("no job parameters → empty jobParameterReferences", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.jobParameterReferences).toHaveLength(0);
  });

  test("jobParameterReferences use YAML locations when available", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob([{ name: "env", default: "dev" }]),
      "job-1",
      "t",
      bundleRoot,
      "/workspace/resources/job.yml",
      "/workspace/resources",
      (yamlPath) =>
        yamlPath === "parameters[0]"
          ? { file: "/workspace/resources/job.yml", line: 7, column: 9 }
          : undefined,
    );

    expect(result.jobParameterReferences[0]).toMatchObject({
      name: "env",
      sourceLine: 7,
      sourceColumn: 9,
    });
  });
});

// --- dependsOn / runIf ---

describe("buildTaskNodeData — dependsOn and runIf", () => {
  test("dependsOn extracted from depends_on task_key values", () => {
    const result = buildTaskNodeData(
      {
        notebook_task: {},
        depends_on: [{ task_key: "extract" }, { task_key: "transform" }],
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.dependsOn).toEqual(["extract", "transform"]);
  });

  test("no depends_on → empty dependsOn", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.dependsOn).toHaveLength(0);
  });

  test("runIf extracted from run_if", () => {
    const result = buildTaskNodeData(
      { notebook_task: {}, run_if: "ALL_SUCCESS" },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.runIf).toBe("ALL_SUCCESS");
  });

  test("no run_if → runIf undefined", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.runIf).toBeUndefined();
  });
});

// --- for_each nested task ---

describe("buildTaskNodeData — for_each nested task", () => {
  test("builds nestedTask from for_each_task.task", () => {
    const result = buildTaskNodeData(
      {
        for_each_task: {
          inputs: "{{tasks.generate.values}}",
          task: { notebook_task: { notebook_path: "notebook.py" } },
        },
      },
      rawJob(),
      "job-1",
      "outer",
      bundleRoot,
    );
    expect(result.nestedTask).toBeDefined();
    expect(result.nestedTask?.taskType).toBe("notebook");
    expect(result.nestedTask?.taskKey).toBe("outer.for_each_task.task");
    expect(result.nestedTask?.parentJobId).toBe("job-1");
  });

  test("non-for_each task → nestedTask undefined", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.nestedTask).toBeUndefined();
  });

  test("for_each_task without a task field → nestedTask undefined", () => {
    const result = buildTaskNodeData(
      { for_each_task: { inputs: "{{tasks.gen.values}}" } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.nestedTask).toBeUndefined();
  });
});

// --- static metadata ---

describe("buildTaskNodeData — metadata fields", () => {
  test("taskKey and parentJobId are set correctly", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "resources.jobs.ingest_job",
      "extract",
      bundleRoot,
    );
    expect(result.taskKey).toBe("extract");
    expect(result.parentJobId).toBe("resources.jobs.ingest_job");
  });

  test("sourceLine and sourceColumn are 0 (not available from CLI JSON)", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.sourceLine).toBe(0);
    expect(result.sourceColumn).toBe(0);
  });

  test("sourceLine and sourceColumn use the task YAML location when available", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
      "/workspace/resources/job.yml",
      "/workspace/resources",
      (yamlPath) =>
        yamlPath === "tasks.t"
          ? { file: "/workspace/resources/job.yml", line: 12, column: 9 }
          : undefined,
    );

    expect(result.sourceLine).toBe(12);
    expect(result.sourceColumn).toBe(9);
  });

  test("dbiComment is undefined", () => {
    const result = buildTaskNodeData(
      { notebook_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.dbiComment).toBeUndefined();
  });
});

// Every task payload key in `databricks bundle schema` (CLI 1.17.0).
describe("buildTaskNodeData: taskType covers every schema task type", () => {
  const cases: Array<[string, string]> = [
    ["notebook_task", "notebook"],
    ["clean_rooms_notebook_task", "notebook"],
    ["sql_task", "sql"],
    ["python_wheel_task", "python_wheel"],
    ["spark_jar_task", "spark_jar"],
    ["spark_python_task", "spark_python"],
    ["spark_submit_task", "spark_submit"],
    ["pipeline_task", "pipeline"],
    ["run_job_task", "run_job"],
    ["dbt_task", "dbt"],
    ["dbt_platform_task", "dbt"],
    ["dbt_cloud_task", "dbt_cloud"],
    ["condition_task", "condition"],
    ["for_each_task", "for_each"],
    ["dashboard_task", "dashboard"],
    ["power_bi_task", "power_bi"],
    ["alert_task", "alert"],
    ["ai_runtime_task", "ai_runtime"],
    ["gen_ai_compute_task", "gen_ai_compute"],
    ["python_operator_task", "python_operator"],
    ["ai_function_task", "ai_function"],
  ];

  test.each(cases)("%s → %s", (payloadKey, expected) => {
    const result = buildTaskNodeData(
      { [payloadKey]: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe(expected);
  });

  test("an unrecognised *_task key → unknown", () => {
    const result = buildTaskNodeData(
      { brand_new_task: {} },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.taskType).toBe("unknown");
  });
});

describe("buildTaskNodeData: workspace paths are not checked locally", () => {
  test.each([
    "/Users/someone@example.com/notebooks/ingest",
    "/Shared/notebooks/ingest",
    "/Repos/someone/project/ingest",
    "/Workspace/Users/someone/ingest",
  ])("%s is not reported as a missing local file", (notebookPath) => {
    const result = buildTaskNodeData(
      { notebook_task: { notebook_path: notebookPath } },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );
    expect(result.fileReferences).toMatchObject([
      { path: notebookPath, resolvedPath: undefined, exists: false },
    ]);
  });
});

describe("buildTaskNodeData — #609 escaped $${...} and yamlPathSegments", () => {
  test("skips escaped $${var.x} and $${resources...} while keeping unescaped refs", () => {
    const result = buildTaskNodeData(
      {
        notebook_task: {
          notebook_path: "$${var.literal}/notebook.py",
          base_parameters: {
            escaped_only: "$${var.x}",
            mixed: "$${var.x}-${var.real}",
            escaped_resource: "$${resources.pipelines.p.id}",
            real_resource: "${resources.pipelines.q.id}",
          },
        },
      },
      rawJob(),
      "job-1",
      "t",
      bundleRoot,
    );

    expect(result.variableReferences.map((ref) => ref.variableName)).toEqual(["real"]);
    expect(result.resourceReferences.map((ref) => ref.resourceName)).toEqual(["q"]);
    expect(result.taskParameterReferences.find((p) => p.name === "escaped_only")?.containsVariableRef).toBe(false);
    expect(result.taskParameterReferences.find((p) => p.name === "mixed")?.containsVariableRef).toBe(true);
    expect(containsTemplate("$${var.x}/file.py")).toBe(false);
    expect(containsTemplate("$${var.x}/${var.y}")).toBe(true);
    expect(containsTemplate("{{job.parameters.x}}")).toBe(true);
  });

  test("preserves yamlPathSegments for dotted keys and for_each_task inner tasks without changing yamlPath", () => {
    const dottedTask = buildTaskNodeData(
      {
        notebook_task: {
          base_parameters: {
            "outer.key": "${var.outer_val}",
          },
        },
      },
      rawJob(),
      "job-1",
      "dotted",
      bundleRoot,
    );
    expect(dottedTask.variableReferences[0]).toMatchObject({
      variableName: "outer_val",
      yamlPath: "tasks.dotted.notebook_task.base_parameters.outer.key",
      yamlPathSegments: ["tasks", "dotted", "notebook_task", "base_parameters", "outer.key"],
    });

    const loopTask = buildTaskNodeData(
      {
        for_each_task: {
          inputs: "[1]",
          task: {
            notebook_task: {
              notebook_path: "notebook.py",
              base_parameters: {
                "a.b": "${var.dotted_val}",
              },
            },
            spark_conf: {
              "spark.app.name": "${var.app_name}",
            },
          },
        },
      },
      rawJob(),
      "job-1",
      "loop",
      bundleRoot,
    );
    expect(loopTask.nestedTask?.variableReferences).toMatchObject([
      {
        variableName: "dotted_val",
        yamlPath: "tasks.loop.for_each_task.task.notebook_task.base_parameters.a.b",
        yamlPathSegments: ["tasks", "loop", "for_each_task", "task", "notebook_task", "base_parameters", "a.b"],
      },
      {
        variableName: "app_name",
        yamlPath: "tasks.loop.for_each_task.task.spark_conf.spark.app.name",
        yamlPathSegments: ["tasks", "loop", "for_each_task", "task", "spark_conf", "spark.app.name"],
      },
    ]);
  });
});
