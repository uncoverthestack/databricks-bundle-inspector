/**
 * Names whose code can't hide a table from the pipeline reader (#437): what Spark, Python and
 * the packages on every cluster offer. A call to anything else, and not found in the bundle,
 * may read or create tables the inspector can't see, so it says so.
 *
 * An entry too few only adds a "may read more" note; one too many would hide a table.
 */

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/));

/** Methods of Spark's DataFrame, Column, reader, writer, catalog, window and type classes (PySpark's own source). */
export const SPARK_METHODS = words(`active add addArtifact addArtifacts addListener addTag agg alias appName append approxQuantile asDict asNondeterministic asTable asc asc_nulls_first
asc_nulls_last astype avg awaitAnyTermination awaitTermination between bitwiseAND bitwiseOR bitwiseXOR bucketBy builder cache cacheTable can_convert
cast catalog checkpoint className clearCache clearProgressHandlers clearTags client clusterBy coalesce colRegex collationProvider collect columns conf
config contains convert copyFromLocalToFs corr count cov create createDataFrame createExternalTable createGlobalTempView createOrReplace
createOrReplaceGlobalTempView createOrReplaceTempView createTable createTempView crossJoin crosstab csv cube currentCatalog currentDatabase currentRow
dataSource dataType database databaseExists desc desc_nulls_first desc_nulls_last describe description deserialize distinct drop dropDuplicates
dropDuplicatesWithinWatermark dropFields dropGlobalTempView dropTempView drop_duplicates dropna dtypes enableHiveSupport endswith eqNullSafe exceptAll
exception executionInfo exists explain fieldNames fill fillna filter first foreach foreachBatch foreachPartition format freqItems fromDDL fromJson
functionExists get getActiveSession getAll getCollationMetadata getCollationsMap getDatabase getField getFunction getItem getOrCreate getTable getTags
groupBy groupby groupingSets head hint id ilike inputFiles insertInto interruptAll interruptOperation interruptTag intersect intersectAll isActive
isBucket isCached isCluster isEmpty isLocal isModifiable isNaN isNotNull isNull isPartition isStreaming isTemporary isUTF8BinaryCollation is_cached
isin jdbc join json jsonValue lastProgress lateralJoin like limit listCatalogs listColumns listDatabases listFunctions listTables load localCheckpoint
locationUri mapInArrow mapInPandas master max mean melt mergeInto metadataColumn min mode module na name namespace nullable observe offset option
options orc orderBy otherwise outer outputMode over overwrite overwritePartitions pandas_api parquet parseJson partitionBy partitionedBy persist pivot
plot printSchema processAllAvailable profile providerICU providerSpark providers queryName randomSplit range rangeBetween read readStream
recentProgress recoverPartitions refreshByPath refreshTable register registerFunction registerJavaFunction registerJavaUDAF registerProgressHandler
registerTempTable remote removeListener removeProgressHandler removeTag repartition repartitionByRange replace resetTerminated returnType rlike rollup
rowsBetween runId sameSemantics sample sampleBy save saveAsTable scalaUDT scalar schema schemaCollationValue select selectExpr semanticHash serialize
set setCurrentCatalog setCurrentDatabase show simpleString sort sortBy sortWithinPartitions sparkSession sql sqlType start startswith stat status stop
storageLevel streams substr subtract sum summary table tableExists tableProperty tableType tail take text to toArrow toDDL toDF toJson toLocalIterator
toNullable toPandas toPython toTable transform transpose treeString trigger try_cast tvf typeName udf udtf unboundedFollowing unboundedPreceding
uncacheTable union unionAll unionByName unpersist unpivot unset using version when where withColumn withColumnRenamed withColumns withColumnsRenamed
withField withMetadata withWatermark write writeStream writeTo xml`);

/** Methods of Python's own text, number, list, dictionary, date, pattern and path values. */
export const PYTHON_METHODS = words(`absolute add adjusted anchor append as_integer_ratio as_posix as_tuple as_uri astimezone bit_count bit_length canonical capitalize casefold center
chmod clear combine compare compare_signal compare_total compare_total_mag conjugate copy copy_abs copy_into copy_negate copy_sign count ctime cwd
date day days decode denominator difference difference_update discard drive dst encode end endpos endswith exists exp expand expandtabs expanduser
extend find findall finditer flags fma fold format format_map from_bytes from_float from_number from_uri fromhex fromisocalendar fromisoformat
fromkeys fromordinal fromtimestamp full_match fullmatch get glob group groupdict groupindex groups hardlink_to hex home hour imag index info insert
intersection intersection_update is_absolute is_block_device is_canonical is_char_device is_dir is_fifo is_file is_finite is_infinite is_integer
is_junction is_mount is_nan is_normal is_qnan is_relative_to is_signed is_snan is_socket is_subnormal is_symlink is_zero isalnum isalpha isascii
isdecimal isdigit isdisjoint isidentifier islower isnumeric isocalendar isoformat isoweekday isprintable isspace issubset issuperset istitle isupper
items iterdir join joinpath keys lastgroup lastindex lchmod ljust ln log10 logb logical_and logical_invert logical_or logical_xor lower lstat lstrip
maketrans match max max_mag microsecond microseconds min min_mag minute mkdir month move move_into name next_minus next_plus next_toward normalize now
number_class numerator open owner parent parents parser partition parts pattern pop popitem pos prefixmatch quantize radix re read_bytes read_text
readlink real regs relative_to remainder_near remove removeprefix removesuffix rename replace resolution resolve reverse rfind rglob rindex rjust
rmdir root rotate rpartition rsplit rstrip same_quantum samefile scaleb scanner search second seconds setdefault shift sort span split splitlines sqrt
start startswith stat stem strftime string strip strptime sub subn suffix suffixes swapcase symlink_to symmetric_difference
symmetric_difference_update time timestamp timetuple timetz title to_bytes to_eng_string to_integral to_integral_exact to_integral_value today
toordinal total_seconds touch translate tzinfo tzname union unlink update upper utcfromtimestamp utcnow utcoffset utctimetuple values walk weekday
with_name with_segments with_stem with_suffix write_bytes write_text year zfill`);

/** Python's own functions and exceptions, without the ones that run code by name. */
export const PYTHON_FUNCTIONS = words(`ArithmeticError AssertionError AttributeError BaseException BaseExceptionGroup BlockingIOError BrokenPipeError BufferError BytesWarning
ChildProcessError ConnectionAbortedError ConnectionError ConnectionRefusedError ConnectionResetError DeprecationWarning EOFError Ellipsis
EncodingWarning EnvironmentError Exception ExceptionGroup False FileExistsError FileNotFoundError FloatingPointError FutureWarning GeneratorExit
IOError ImportCycleError ImportError ImportWarning IndentationError IndexError InterruptedError IsADirectoryError KeyError KeyboardInterrupt
LookupError MemoryError ModuleNotFoundError NameError None NotADirectoryError NotImplemented NotImplementedError OSError OverflowError
PendingDeprecationWarning PermissionError ProcessLookupError PythonFinalizationError RecursionError ReferenceError ResourceWarning RuntimeError
RuntimeWarning StopAsyncIteration StopIteration SyntaxError SyntaxWarning SystemError SystemExit TabError TimeoutError True TypeError
UnboundLocalError UnicodeDecodeError UnicodeEncodeError UnicodeError UnicodeTranslateError UnicodeWarning UserWarning ValueError Warning
ZeroDivisionError abs aiter all anext any ascii bin bool bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate
filter float format frozendict frozenset hasattr hash hex id input int isinstance issubclass iter len list map max memoryview min next object oct open
ord pow print property range repr reversed round sentinel set setattr slice sorted staticmethod str sum super tuple type zip`);

/**
 * Packages importable on serverless environment versions 1 to 6 (listed live, CLI v1.33.0,
 * 2026-12-24), without names a team is likely to use for its own code, such as `src`.
 */
export const INSTALLED_PACKAGES = words(`Cython IPython PIL aiohappyeyeballs aiohttp aiosignal annotated_doc annotated_types anyio argon2 arro3 arrow asttokens astunparse async_lru attr attrs
autocommand azure babel backcall backports black blackd bleach blinker boto3 botocore bs4 cachetools certifi cffi chardet charset_normalizer click
cloudpickle comm contourpy cryptography cycler cython dataclasses_json dateutil dbruntime debugpy decorator defusedxml delta deltalake deprecated dill
distlib distro dlt docstring_to_markdown dotenv entrypoints fastapi fastjsonschema fb303 filelock fontTools fqdn frozenlist fsspec git gitdb google
google_crc32c grpc grpc_status h11 hf_xet hive_metastore httpcore httplib2 httpx huggingface_hub idna images importlib_metadata importlib_resources
inflect iniconfig ipykernel ipykernel_launcher ipython_genutils ipython_pygments_lexers ipywidgets isodate isoduration jaraco jedi jeepney jinja2
jiter jmespath joblib json5 jsonpatch jsonpointer jsonschema jsonschema_specifications jupyter jupyter_client jupyter_core jupyter_events jupyter_lsp
jupyter_server jupyter_server_terminals jupyterlab jupyterlab_plotly jupyterlab_pygments jupyterlab_server jupyterlab_widgets jwt keyring kiwisolver
langchain_core langchain_openai langsmith lark litellm lxml markdown_it markupsafe marshmallow matplotlib matplotlib_inline mccabe mdurl mistune
mlflow mmh3 more_itertools mpl_toolkits msal msal_extensions msrest multidict mypy_extensions nbclassic nbclient nbconvert nbformat nest_asyncio
nodeenv notebook_shim numpy oauthlib openai opentelemetry orjson overrides packaging pandas pandocfilters parso pathspec patsy pexpect pickleshare pip
pkg_resources platformdirs plotly pluggy prometheus_client prompt_toolkit propcache psutil psycopg2 ptyprocess pure_eval pvectorc py4j pyarrow
pyarrow_hotfix pyasn1 pyasn1_modules pycparser pydantic pydantic_core pyflakes pygments pyiceberg pylsp pylsp_jsonrpc pyodbc pyparsing pyright
pyroaring pyrsistent pyspark pytest pythonjsonlogger pytokens pytz pyximport referencing regex requests requests_oauthlib requests_toolbelt
rfc3339_validator rfc3986_validator rfc3987_syntax rich rope rpds rsa s3transfer scipy seaborn secretstorage send2trash setuptools shellingham six
sklearn smmap sniffio sortedcontainers soupsieve sqlparse stack_data starlette statsmodels strictyaml tenacity terminado threadpoolctl tiktoken
tiktoken_ext tinycss2 tokenize_rt tokenizers tomli tornado tqdm traitlets typeguard typer typing_extensions typing_inspect typing_inspection tzdata
ujson uri_template urllib3 uuid_utils uvicorn virtualenv wcwidth webcolors webencodings websocket whatthepatch wheel whenever widgetsnbextension wrapt
yaml yapf yarl zipp zmq zstandard`);

/** `databricks` is shared by packages: only these are on every cluster (`databricks.labs` isn't). */
export const DATABRICKS_PACKAGES = words("sdk connect sql");
