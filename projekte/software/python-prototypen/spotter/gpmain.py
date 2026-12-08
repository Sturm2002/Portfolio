import geopandas as gpd
import json
from copy import deepcopy
from os import system
import geopandas as gpd
import time
from shapely.geometry import Polygon

only_wohn = None
only_wendekreise = None
only_parking = None

minsize = 5000
mindistancetoresidential = 500 


"""
Overpass Script

[out:json][timeout:25];
// Suchbereich auf die aktuelle Kartenansicht setzen
(
  way["landuse"="residential"]({{bbox}}); // Wohngebiete als Fläche
  node["highway"="turning_circle"]({{bbox}}); // Wendekreise als Mittelpunkt
  way["amenity"="parking"]({{bbox}}); // Parkplätze als Mittelpunkt
);

// Ergebnisse ausgeben
out geom; // Wohngebiete als Geometrie
//out center; // Wendekreise & Parkplätze als Mittelpunkt


"""
def myPrint(st):
    print("[" + str(time.time()) + "] " + st )

print("Initialisation")

def add_area_column(geo_df, column_name="area"):
    """
    Fügt eine neue Spalte mit der Fläche jedes Polygons hinzu.
    
    :param geo_df: GeoDataFrame mit einer 'geometry'-Spalte
    :param column_name: Name der neuen Spalte für die Flächenwerte
    :return: GeoDataFrame mit zusätzlicher Spalte
    """
    geo_df[column_name] = geo_df.geometry.area
    return geo_df

def remove_empty_columns(geo_df):
    """
    Entfernt alle Spalten, die nur None-Werte enthalten.
    
    :param geo_df: GeoDataFrame
    :return: Bereinigtes GeoDataFrame
    """
    return geo_df.dropna(axis=1, how='all')

def keep_only_columns(geo_df, columns_to_keep):
    return geo_df[columns_to_keep]

def filter_parking_near_residential(only_parking : gpd.GeoDataFrame, only_wohn : gpd.GeoDataFrame, distance=10):
    """
    Filtert alle Parkflächen, die sich im Umkreis von 50m um Wohngebiete befinden.
    
    :param only_parking: GeoDataFrame mit Parkflächen
    :param only_wohn: GeoDataFrame mit Wohngebieten
    :param distance: Distanz in Metern für den Umkreisfilter
    :return: Gefiltertes GeoDataFrame mit Parkflächen, die sich nicht im Umkreis befinden
    """
    print("-- Convert CRS")
    only_wohn_proj = only_wohn.to_crs(epsg=3857)
    only_parking_proj = only_parking.to_crs(epsg=3857)
    print("-- Get Area")
    only_wohn_proj["area_m2"] = only_wohn_proj.geometry.area
    only_wohn_buffer = only_wohn_proj.copy()
    print("-- Create Buffer")
    only_wohn_buffer["geometry"] = only_wohn_buffer.geometry.buffer(distance)
    print("-- Combine Buffer with Area")
    combined_buffer = only_wohn_buffer.union_all()
    print("-- Calculate Intersection")
    only_parking_proj = only_parking_proj[~only_parking_proj.geometry.intersects(combined_buffer)]
    return only_parking_proj

print("Reading GeoJson...")

geodf = gpd.read_file("export.geojson")
geodfcrs = geodf.crs

print("Filtering Columns")
print(geodf.head())
geodf = keep_only_columns(geodf, [ "id","@id","access","amenity","landuse","surface","fee","geometry"
                               ])

geodf = geodf.dropna(axis=1,how='all')
print(geodf)

print("Find only Residentials")
only_wohn = geodf[(geodf["landuse"] == "residential") & (geodf.geometry.geom_type == "Polygon")]


print("Find only Parkings")
only_parking = geodf[(geodf["amenity"] == "parking") & (geodf.geometry.geom_type == "Polygon")]

print("Find only Turning Circles")
only_wendekreise = geodf[(geodf.geometry.geom_type == "Point")]

print("Find outside of Residential areas")
good_parking = filter_parking_near_residential(only_parking,only_wohn,mindistancetoresidential)
good_parking = good_parking.to_crs(epsg=3857)

print("Calculate area")
good_parking["area_m2"] = good_parking.geometry.area

print("Filter too small")
good_parking = good_parking[(good_parking["area_m2"] >= minsize)]

print("find Centers")
good_parking_centers = good_parking.geometry.centroid
good_parking_centers = good_parking_centers.to_crs(geodfcrs)


print("convert GeoJson to output")
center_list = good_parking_centers.to_list()
for i in range(len(center_list)):
    center_list[i] = [center_list[i].x,center_list[i].y]

outputlinktemplate = "https://www.openstreetmap.org/?mlat=lat&mlon=lng"
outputstr = ""
for i in center_list:

    outputlink = deepcopy(outputlinktemplate).replace("lat",str(i[1]))
    outputlink = outputlink.replace("lng",str(i[0]))
    outputstr += outputlink + "\n"

#outputtemplate["features"].append(wohn)
print("Write to File")
file = open("outputlink.txt","+w")
file.write(outputstr)
file.close()
