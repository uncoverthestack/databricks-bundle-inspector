from setuptools import setup

setup(
    name="probe",
    version="0.0.1",
    packages=["probe"],
    entry_points={"console_scripts": ["main=probe:main"]},
)
