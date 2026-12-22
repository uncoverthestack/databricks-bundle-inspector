{% macro check(v) %}
  {% if '{' ~ '{' in v %}
    {{ exceptions.raise_compiler_error('PASSED_ON_AS_TEXT ' ~ v) }}
  {% endif %}
  {{ log(v, info=True) }}
{% endmacro %}
